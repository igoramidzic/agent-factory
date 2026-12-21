import { gunzipSync } from "node:zlib";
import { Agent } from "node:https";
import type { Writable } from "node:stream";
import { PACKAGE_ORIGIN, type PackageRegistry } from "@af/core";
import { mirrorNetwork, publicAddress } from "./pnpm-mirror";
import { npmRegistry } from "./npm-registry";
import { pythonRegistry } from "./python-registry";
import { dotnetRegistry } from "./dotnet-registry";

const providers = { npm: npmRegistry, python: pythonRegistry, dotnet: dotnetRegistry };
const allowed = new Set([
  "registry.npmjs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "api.nuget.org",
]);

// Per preparation. Clients never supply a host, method, headers or a request body.
// Pin each TLS connection to a checked public address, including retries.
function downloads(signal: AbortSignal) {
  const agent = new Agent({ keepAlive: true, maxSockets: 12 });
  signal.addEventListener("abort", () => agent.destroy(), { once: true });
  const addresses = new Map<string, Promise<string>>();
  let remaining = 512 * 1024 * 1024;
  let expanded = 2 * 1024 * 1024 * 1024;
  return async (host: string, path: string) => {
    if (!allowed.has(host) || !path.startsWith("/") || path.length > 1024 || remaining <= 0)
      throw Error();
    signal.throwIfAborted();
    if (!addresses.has(host)) addresses.set(host, publicAddress(host, signal));
    const address = await addresses.get(host)!;
    signal.throwIfAborted();
    const metadata = host === "registry.npmjs.org" && !path.endsWith(".tgz");
    const response = await mirrorNetwork.request({
      hostname: address,
      port: 443,
      family: 4,
      servername: host,
      agent,
      path,
      method: "GET",
      rejectUnauthorized: true,
      headers: {
        Host: host,
        ...(metadata && { "Accept-Encoding": "gzip" }),
        Accept: host === "pypi.org" ? "application/vnd.pypi.simple.v1+json" : "*/*",
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
    });
    try {
      const cap = 96 * 1024 * 1024;
      if (
        response.statusCode !== 200 ||
        (response.headers["content-encoding"] &&
          (!metadata || response.headers["content-encoding"] !== "gzip")) ||
        Number(response.headers["content-length"] ?? 0) > Math.min(remaining, cap)
      )
        throw Error();
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const chunk of response) {
        if (
          !Buffer.isBuffer(chunk) ||
          (size += chunk.length) > cap ||
          (remaining -= chunk.length) < 0
        )
          throw Error();
        chunks.push(chunk);
      }
      if (!size) throw Error();
      const bytes = Buffer.concat(chunks, size);
      const payload = response.headers["content-encoding"]
        ? gunzipSync(bytes, { maxOutputLength: Math.min(cap, expanded) })
        : bytes;
      if ((expanded -= payload.length) < 0) throw Error();
      return payload;
    } finally {
      response.destroy();
    }
  };
}

// A loopback registry in the networkless preparation box. Only this process
// owns the duplex channel. Package-manager output is never protocol input.
// Responses are framed as "id length mime\n" followed by that many raw bytes.
const bridge = String.raw`
const responses = new Map(), queue=[];
function pump() {
  while (queue.length && responses.size<8) {
    const [url,res]=queue.shift();
    responses.set(++id,res);
    process.stdout.write(id+" "+url+"\n");
  }
}
let id=0, header="", left=0, response;
process.stdin.on("data", bytes => {
  while (bytes.length) {
    if (left===0) {
      const end=bytes.indexOf(10);
      if(end<0){ header+=bytes.toString(); return; }
      const [n,len,type]=(header+bytes.subarray(0,end).toString()).split(" ");
      header="";
      bytes=bytes.subarray(end+1);
      response=responses.get(+n);
      responses.delete(+n);
      pump();
      left=+len;
      if(!left){response.writeHead(404).end();continue;}
      response.writeHead(200,{"content-type":type,"content-length":left,"cache-control":"public, max-age=86400"});
    }
    const n=Math.min(left,bytes.length);
    response.write(bytes.subarray(0,n));
    bytes=bytes.subarray(n);
    left-=n;
    if(!left) response.end();
  }
});
process.stdin.on("end",()=>process.exit(1));
const http=require("node:http");
http.createServer((req,res)=>{
  if(req.method!=="GET" || req.url.length>1024) return res.writeHead(400).end();
  if(queue.length>=512)return res.writeHead(429).end();
  queue.push([req.url,res]);
  pump();
}).listen(4873,"127.0.0.1",()=>{
  const child=require("node:child_process").spawn("bash",["-ec",process.env.AF_DOWNLOAD],{stdio:["ignore","ignore","ignore"]});
  child.on("exit",code=>process.exit(code===0?0:1));
});
`;

// Serialize writes to prevent frames from interleaving; the callback also
// applies backpressure to concurrent registry requests.
function write(stdin: Writable, bytes: Buffer | string) {
  return new Promise<void>((resolve, reject) =>
    stdin.write(bytes, (error) => (error ? reject(error) : resolve())),
  );
}

export const packageRegistry: PackageRegistry = {
  key: "public-registries-v1",
  async prepare(box, download, signal, timeoutMs) {
    const stop = new AbortController();
    const active = AbortSignal.any([signal, stop.signal]);
    const get = downloads(active);
    const handler = providers[download.family];
    let input: Writable | undefined;
    let pending = "",
      count = 0,
      inFlight = 0;
    let writes = Promise.resolve();
    async function respond(id: number, path: string) {
      const reply = await handler(path, PACKAGE_ORIGIN, get).catch(() => undefined);
      if (active.aborted || !input) return;
      const stdin = input;
      writes = writes.then(async () => {
        if (active.aborted) return;
        if (!reply || /[\r\n]/.test(reply.type)) return write(stdin, id + " 0 error\n");
        await write(stdin, id + " " + reply.bytes.length + " " + reply.type + "\n");
        await write(stdin, reply.bytes);
      });
      await writes;
    }
    try {
      const result = await box.exec("node -e '" + bridge + "'", {
        env: { AF_DOWNLOAD: download.command, CI: "true", COREPACK_ENABLE_NETWORK: "0" },
        timeoutMs,
        signal: active,
        exchange(stdin) {
          input = stdin;
        },
        onOutput(stream, bytes) {
          if (stream !== "stdout" || active.aborted) return;
          pending += Buffer.from(bytes).toString("latin1");
          let end;
          while ((end = pending.indexOf("\n")) >= 0) {
            const line = pending.slice(0, end);
            pending = pending.slice(end + 1);
            const parts = /^(\d+) (\/[!-~]{0,1023})$/.exec(line);
            if (!parts || Number(parts[1]) !== ++count || count > 5000 || ++inFlight > 64) {
              stop.abort();
              return;
            }
            void respond(count, parts[2]!)
              .catch(() => stop.abort())
              .finally(() => {
                inFlight--;
              });
          }
          if (pending.length > 1040) stop.abort();
        },
      });
      if (result.timedOut) return "timeout";
      return result.exitCode === 0 && input && !pending && !active.aborted ? "ready" : "failed";
    } catch {
      signal.throwIfAborted();
      return "failed";
    } finally {
      stop.abort();
      input?.end();
    }
  },
};
