import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

export interface Certificate {
  key: Buffer;
  cert: Buffer;
  /** Where the certificate is, for those who have to trust it. */
  path: string;
}

const CONFIG = `[req]
distinguished_name = name
x509_extensions = extensions
prompt = no
[name]
CN = localhost
[extensions]
basicConstraints = critical, CA:TRUE
subjectAltName = DNS:localhost, IP:127.0.0.1
`;

/**
 * A certificate for this machine alone, made anew each time so that no key is kept anywhere. Chats
 * push to GitLab over HTTPS only, so a simulated one needs it.
 */
export async function createCertificate(directory: string): Promise<Certificate> {
  const [config, key, path] = ["request.cnf", "key.pem", "cert.pem"].map((name) =>
    join(directory, name),
  ) as [string, string, string];
  await writeFile(config, CONFIG);
  const wanted = `req -x509 -newkey rsa:2048 -nodes -sha256 -days 2`.split(" ");
  const files = ["-config", config, "-keyout", key, "-out", path];
  await promisify(execFile)("openssl", [...wanted, ...files]);
  return { key: await readFile(key), cert: await readFile(path), path };
}
