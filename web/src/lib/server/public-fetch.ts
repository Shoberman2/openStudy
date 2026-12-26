import "server-only";
// Reads a small JSON document from an address somebody else chose (spec 54.5: an assistant's details at
// its own https address). Whoever sends that address must not be able to point this server at itself, at
// the network it runs in, or at anything large or slow, so: https only, names only, the name's addresses
// are checked and the connection goes to exactly those, no redirects, 5 seconds, 64 KB.
import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import { request as httpsRequest, type RequestOptions } from "node:https";
import type { ClientRequest, IncomingMessage } from "node:http";
import { BlockList, isIP } from "node:net";

export const DOCUMENT_BYTES = 64 * 1024;
const TIMEOUT_MS = 5_000;

// Addresses that are not on the public internet (RFC 6890 and the registries it set up).
const notPublic = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  notPublic.addSubnet(net, bits, "ipv4");
// Inside the public IPv6 range: protocol use (Teredo among it), documentation, and 6to4, which wraps any IPv4 address.
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  notPublic.addSubnet(net, bits, "ipv6");
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");

/** Whether an IP address is on the public internet. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !notPublic.check(address, "ipv4");
  // An address with a zone ("fe80::1%en0") only means something on the machine itself.
  return version === 6 && !address.includes("%") && publicV6.check(address, "ipv6") && !notPublic.check(address, "ipv6");
}

/** An https address on a named host, written the usual way: no user, port, fragment, dots to climb or bare domain. */
export function isDocumentAddress(address: string): boolean {
  if (address.length > 500 || address.includes("#") || !URL.canParse(address)) return false;
  const u = new URL(address);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  return u.href === address && u.protocol === "https:" && !u.username && !u.password && !u.port && u.pathname !== "/" && !isIP(host) && host.includes(".") && !host.endsWith(".");
}

type Resolve = (host: string, options: LookupOptions & { all: true }, done: (error: Error | null, found: LookupAddress[]) => void) => void;
type Done = (error: Error | null, address: string | LookupAddress[], family?: number) => void;
const NOT_PUBLIC = "ENOTPUBLIC";

/**
 * Looks a name up for a connection and refuses it when any of its addresses is not public. The connection
 * uses the addresses checked here, so a name that answers differently a moment later gains nothing.
 */
export const publicLookup =
  (resolve: Resolve = dnsLookup) =>
  (host: string, options: LookupOptions, done: Done): void =>
    resolve(host, { ...options, all: true }, (error, found) => {
      if (error) return done(error, []);
      if (!found.length || !found.every((a) => isPublicAddress(a.address))) return done(Object.assign(new Error("not a public address"), { code: NOT_PUBLIC }), []);
      if (options.all) return done(null, found);
      done(null, found[0].address, found[0].family);
    });

type Send = (address: URL, options: RequestOptions, done: (res: IncomingMessage) => void) => ClientRequest;
export type Document = {
  json: unknown;
  /** How long its server lets it be kept, in seconds; null when it does not say. */
  maxAge: number | null;
};
/** What could not be read: `gone` may work a moment later, `bad` was read and is no such document. */
export type NoDocument = "gone" | "bad";

const maxAgeOf = (header: string | undefined): number | null => {
  if (/\bno-(?:store|cache)\b/i.test(header ?? "")) return 0;
  const m = /\bmax-age=(\d{1,9})\b/i.exec(header ?? "");
  return m ? Number(m[1]) : null;
};

/** The JSON document at an address `isDocumentAddress` accepts. */
export function fetchDocument(address: string, send: Send = httpsRequest, timeoutMs = TIMEOUT_MS): Promise<Document | NoDocument> {
  return new Promise((resolve) => {
    const finish = (result: Document | NoDocument) => {
      clearTimeout(timer);
      resolve(result);
      req.destroy();
    };
    const req = send(
      new URL(address),
      // A connection of its own: one kept open by something else would skip the lookup above.
      { method: "GET", agent: false, lookup: publicLookup() as RequestOptions["lookup"], headers: { accept: "application/json", "accept-encoding": "identity", "user-agent": "OpenStudy" } },
      (res) => {
        const type = res.headers["content-type"] ?? "";
        // Redirects are not followed: the document has to be at the address that names it.
        if (res.statusCode !== 200) return finish((res.statusCode ?? 500) >= 500 ? "gone" : "bad");
        if (!/^application\/(?:[\w.-]+\+)?json\b/i.test(type)) return finish("bad");
        const parts: Buffer[] = [];
        let size = 0;
        res.on("data", (part: Buffer) => {
          size += part.length;
          if (size > DOCUMENT_BYTES) return finish("bad");
          parts.push(part);
        });
        res.on("error", () => finish("gone"));
        res.on("close", () => finish("gone"));
        res.on("end", () => {
          try {
            finish({ json: JSON.parse(Buffer.concat(parts).toString("utf8")), maxAge: maxAgeOf(res.headers["cache-control"]) });
          } catch {
            finish("bad");
          }
        });
      },
    );
    // For the whole exchange, name lookup included.
    const timer = setTimeout(() => finish("gone"), timeoutMs);
    req.on("error", (e: NodeJS.ErrnoException) => finish(e.code === NOT_PUBLIC || e.code === "ENOTFOUND" ? "bad" : "gone"));
    req.end();
  });
}
