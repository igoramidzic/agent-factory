/** Only built-in Node modules, so the fixture never needs a registry. */
export const serviceFiles = {
  "compose.yaml": "services:\n  db:\n    image: postgres:16\n  cache:\n    image: redis:7\n",
  "services.test.cjs": `
const {test} = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const {once} = require("node:events");
test("fresh databases", async () => {
  assert(!Object.values(require("node:os").networkInterfaces()).flat().some(ip => !ip.internal));
  for (const name of ["DATABASE_URL", "REDIS_URL"]) {
    const url = new URL(process.env["TEST_" + name]);
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(process.env["TEST_" + name], process.env[name]);
    const socket = net.createConnection(Number(url.port), url.hostname);
    try {
      await once(socket, "connect");
      if (name === "REDIS_URL") {
        socket.write("SET unique value NX\\r\\n");
        assert.equal(String((await once(socket, "data"))[0]), "+OK\\r\\n");
      }
    } finally { socket.destroy(); }
  }
});
`,
};
