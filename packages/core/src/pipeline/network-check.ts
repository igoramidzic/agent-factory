/**
 * Tells a network that blocks a box from one that blocks the whole service: the
 * same connections, tried from both. Every address comes from the operator's
 * settings, never from what a command printed, so a repository cannot have the
 * service connect to a host of its choice.
 */

export interface NetworkTargets {
  proxy?: string;
  registries: string[];
}

/** Runs a fixed Node program somewhere and returns what it printed. */
export type NetworkSide = (program: string, input: string, signal: AbortSignal) => Promise<string>;

export interface NetworkResult {
  /** Hosts and ports only. */
  route: string;
  box: string;
  service: string;
}

export const NETWORK_CHECK_MS = 10_000;

// Addresses arrive on stdin, since a proxy's can hold a password. No request is
// sent past the connection, so the certificate is not in question here.
const PROGRAM = String.raw`
const net = require("node:net"), tls = require("node:tls");
const connect = (to, ready) =>
  to.tls
    ? tls.connect({ host: to.host, port: to.port, rejectUnauthorized: false, ...(!net.isIP(to.host) && { servername: to.host }) }, ready)
    : net.connect(to.port, to.host, ready);
const attempt = ({ to, proxy }) =>
  new Promise((resolve) => {
    let socket;
    const done = (result) => {
      clearTimeout(timer);
      socket?.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => done("timed out"), 6000);
    socket = connect(proxy ?? to, () => {
      if (!proxy) return done("connected");
      const target = (to.host.includes(":") ? "[" + to.host + "]" : to.host) + ":" + to.port;
      const auth = proxy.auth ? "Proxy-Authorization: Basic " + proxy.auth + "\r\n" : "";
      socket.write("CONNECT " + target + " HTTP/1.1\r\nHost: " + target + "\r\n" + auth + "\r\n");
      let head = "";
      socket.on("data", (data) => {
        head += data.toString("latin1");
        const status = /^HTTP\/1\.\d (\d{3})/.exec(head)?.[1];
        if (status) done("answered " + status);
        else if (head.length > 100) done("unexpected answer");
      });
    });
    socket.on("error", (error) => done(error.code ?? "failed"));
    socket.on("close", () => done("closed"));
  });
Promise.all(JSON.parse(require("node:fs").readFileSync(0, "utf8")).map(attempt)).then((results) =>
  process.stdout.write(JSON.stringify(results), () => process.exit(0)),
);
`;

function endpoint(address: string) {
  const url = new URL(address);
  const tls = url.protocol === "https:";
  const port = Number(url.port) || (tls ? 443 : 80);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const auth =
    url.username &&
    Buffer.from(decodeURIComponent(url.username) + ":" + decodeURIComponent(url.password)).toString(
      "base64",
    );
  return { name: `${url.hostname}:${port}`, to: { host, port, tls }, auth };
}

/** One line per route, or "no result" where a side gave none. */
export async function compareNetwork(
  targets: NetworkTargets,
  box: NetworkSide,
  service: NetworkSide,
  signal: AbortSignal,
): Promise<NetworkResult[]> {
  const proxy = targets.proxy ? endpoint(targets.proxy) : undefined;
  const routes = targets.registries.map(endpoint).flatMap(({ name, to }) => [
    { route: `${name} directly`, test: { to } },
    ...(proxy
      ? [
          {
            route: `${name} through ${proxy.name}`,
            test: { to, proxy: { ...proxy.to, ...(proxy.auth && { auth: proxy.auth }) } },
          },
        ]
      : []),
  ]);
  const input = JSON.stringify(routes.map((r) => r.test));
  const ask = async (side: NetworkSide): Promise<unknown[]> => {
    try {
      const results: unknown = JSON.parse(await side(PROGRAM, input, signal));
      return Array.isArray(results) ? (results as unknown[]) : [];
    } catch {
      return [];
    }
  };
  const [inBox, inService] = await Promise.all([ask(box), ask(service)]);
  // A box runs untrusted code, so only an answer of the expected shape is repeated.
  const known = (result: unknown) =>
    typeof result === "string" &&
    /^(connected|timed out|closed|failed|unexpected answer|answered \d{3}|[A-Z][A-Z0-9_]{2,60})$/.test(
      result,
    )
      ? result
      : "no result";
  return routes.map(({ route }, i) => ({
    route,
    box: known(inBox[i]),
    service: known(inService[i]),
  }));
}
