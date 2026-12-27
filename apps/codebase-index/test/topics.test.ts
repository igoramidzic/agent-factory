import { describe, expect, it } from "vitest";
import { analyse, findings } from "./analyse";

describe("the topics and queues of a repository", () => {
  it("are read from listeners and senders of the JVM, with names from the settings", () => {
    const { found, links } = analyse({
      "src/Limits.java": `import org.apache.kafka.clients.producer.ProducerRecord;
class Limits {
  static final String AUDIT = "limits.audited";
  @KafkaListener(topics = {"\${limits.topics.payments}", "refunds.created"}, groupId = "limits")
  void onPayment(Payment payment) {
    kafkaTemplate.send("limits.checked", payment.id(), payment);
    producer.send(new ProducerRecord<>(AUDIT, payment));
    kafkaTemplate.send(topicOf(payment), payment);
  }
  @JmsListener(destination = "LIMITS.IN")
  void onMessage(String text) {}
}`,
      "src/main/resources/application.yml": "limits:\n  topics:\n    payments: payments.created\n",
    });
    expect(found).toEqual([
      "uses topic refunds.created at src/Limits.java:4",
      "provides topic limits.checked at src/Limits.java:6",
      "provides topic limits.audited at src/Limits.java:7",
      "uses topic LIMITS.IN at src/Limits.java:10",
      "uses topic payments.created at src/main/resources/application.yml:3",
    ]);
    const payments = links.find(({ name }) => name === "payments.created");
    expect(payments?.places.map(({ path }) => path)).toEqual([
      "src/main/resources/application.yml",
      "src/Limits.java",
    ]);
  });

  it("are read from the clients of other languages", () => {
    expect(
      findings(
        "src/limits.ts",
        `import { Kafka } from "kafkajs";
await producer.send({ topic: "limits.checked", messages });
await consumer.subscribe({ topics: ["payments.created"], fromBeginning: true });`,
      ),
    ).toEqual(["provides topic limits.checked", "uses topic payments.created"]);
    expect(
      findings(
        "limits.py",
        `consumer = KafkaConsumer("payments.created", group_id="limits")\nproducer.send("limits.checked", value=b"")`,
      ),
    ).toEqual(["uses topic payments.created", "provides topic limits.checked"]);
    expect(
      findings(
        "Limits.cs",
        `[ServiceBusTrigger("payments-created", Connection = "bus")] string text\nvar sender = client.CreateSender("limits-checked");`,
      ),
    ).toEqual(["uses topic payments-created", "provides topic limits-checked"]);
  });

  it("are not looked for in a file that has nothing to do with messages", () => {
    expect(findings("src/mail.ts", `mailer.send("weekly-report", user);`)).toEqual([]);
    expect(
      findings("src/bus.ts", `import "kafkajs";\nemitter.send("weekly-report", user);`),
    ).toEqual([]);
  });

  it("are read from settings and from what makes them", () => {
    expect(
      findings(
        "config/limits.properties",
        "app.topic.name=limits.checked\napp.topic.partitions=6\napp.queue.enabled=true",
      ),
    ).toEqual(["uses topic limits.checked"]);
    // What builds the repository has queues of its own.
    expect(findings(".gitlab-ci.yml", "variables:\n  BUILD_QUEUE: large-builders\n")).toEqual([]);
    expect(
      findings(
        "topics.yaml",
        "kind: KafkaTopic\nmetadata:\n  name: limits-checked\nspec:\n  topicName: limits.checked\n",
      ),
    ).toEqual(["provides topic limits.checked [KafkaTopic]"]);
    expect(
      findings(
        "main.tf",
        `resource "google_pubsub_topic" "limits" {\n  name = "limits-checked"\n}`,
      ),
    ).toEqual(["provides topic limits-checked [Terraform]"]);
  });
});
