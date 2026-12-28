/** The topics and queues that a repository writes to and listens on. */

import { topicName } from "@af/codebase-index";
import { type Finds, type Role, type SourceFile } from "./finds";
import { argumentsAt, readArguments, textsOf } from "./source";

/** Only files that speak of messaging: `send` and `subscribe` mean many things elsewhere. */
const MESSAGING =
  /kafka|jms|rabbit|amqp|activemq|servicebus|\bsqs\b|\bsns\b|pubsub|pub\/sub|eventhub|confluent|solace|tibco|ibm\.?mq|streamsbuilder|cloud\.stream|masstransit|nats|kinesis/i;

const LISTENER =
  /@(KafkaListener|KafkaHandler|RabbitListener|JmsListener|SqsListener|StreamListener|Incoming|Outgoing|SendTo|RetryableTopic|Topic|KafkaClient|EventPattern|MessagePattern|ServiceBusTrigger|QueueTrigger)\b\s*(?=\()/g;
const ATTRIBUTE =
  /\[?(ServiceBusTrigger|QueueTrigger|EventHubTrigger|KafkaTrigger|ServiceBusOutput|ServiceBus|Queue)\s*(?=\()/g;
const SENDS = /^(?:Outgoing|SendTo|KafkaClient|ServiceBusOutput)$/;

/**
 * Calls whose first argument is a topic, with who has to make them. A comment can stand between any
 * two words, and is blank here: two `\s*` side by side would try each way to share a long one.
 */
const CALLS: [RegExp, Role, RegExp?][] = [
  [/new\s+ProducerRecord\s*(?:<[^()]{0,80}>\s*)?(?=\()/g, "provides"],
  [/(?<![\w.])ProducerRecord\s*(?:<[^()]{0,80}>\s*)?(?=\()/g, "provides"],
  [
    /([\w$]+)\??\s*\.\s*(?:send|sendDefault|convertAndSend|produce|Produce|ProduceAsync|publish|Publish|PublishAsync|SendAsync|sendMessage|basicPublish)\s*(?:<[^()]{0,80}>\s*)?(?=\()/g,
    "provides",
    /kafka|producer|template|publisher|jms|rabbit|bus|sender|topic|queue|channel|sqs|sns|stream/i,
  ],
  [
    /([\w$]+)\??\s*\.\s*(?:subscribe|Subscribe|basicConsume|consume)\s*(?=\()/g,
    "uses",
    /consumer|kafka|channel|subscriber|jms|rabbit|listener/i,
  ],
  [
    /\b(?:builder|\w*[sS]treamsBuilder|topology)\s*\.\s*(?:stream|table|globalTable)\s*(?:<[^()]{0,80}>\s*)?(?=\()/g,
    "uses",
  ],
  [/\bKafkaConsumer\s*(?=\(\s*["'])/g, "uses"],
  [/\b(?:CreateSender|createSender)\s*(?=\()/g, "provides"],
  [/\b(?:CreateProcessor|CreateReceiver|createReceiver)\s*(?=\()/g, "uses"],
];
/** kafkajs, Micronaut and others name it: `{ topic: "limits" }`. */
const NAMED = /(?<![\w.$])(topics?|topicName|queueName|queue)\s*[:=]\s*(?=["'`[{A-Z$])/g;

export function readTopics(file: SourceFile, finds: Finds) {
  if (file.language.role !== "code" || !MESSAGING.test(file.text)) return;
  const { code, lineAt } = file.source;
  const add = (role: Role, argument: string | undefined, index: number) => {
    for (const text of textsOf(argument ?? ""))
      finds.settled(file, text, (settled) => {
        // What stays open says nothing: any variable can stand there.
        if (!/[\0{}$#%]/.test(settled)) finds.add(role, topicName(settled), file, lineAt(index));
      });
  };
  const listAt = (match: RegExpExecArray) => {
    const open = match.index + match[0].length;
    return argumentsAt(code, open)?.list ?? [];
  };
  for (const match of code.matchAll(file.language.name === "C#" ? ATTRIBUTE : LISTENER)) {
    const { named, plain } = readArguments(listAt(match));
    const given =
      named.get("topics") ??
      named.get("queues") ??
      named.get("destination") ??
      named.get("topicPattern") ??
      named.get("value") ??
      plain[0];
    add(SENDS.test(match[1]!) ? "provides" : "uses", given, match.index);
  }
  for (const [pattern, role, by] of CALLS)
    for (const match of code.matchAll(pattern)) {
      if (by && !by.test(match[1] ?? "")) continue;
      const [first] = listAt(match);
      if (first && !/^[{(]/.test(first)) add(role, first, match.index);
    }
  for (const match of code.matchAll(NAMED)) {
    const at = match.index + match[0].length;
    const list = argumentsAt(code, at);
    const value = list
      ? code.slice(at, list.end)
      : /^[^,;\n)}]{1,200}/.exec(code.slice(at, at + 200))?.[0];
    const before = code.slice(Math.max(0, match.index - 120), match.index);
    // In an annotation that is read above.
    if (/@\w+\([^()]*$/.test(before)) continue;
    add(
      /(?:send|produce|publish)\w*\s*\(\s*\{?[^()]*$/i.test(before) ? "provides" : "uses",
      value,
      match.index,
    );
  }
}
