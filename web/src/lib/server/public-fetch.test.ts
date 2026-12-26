import { createServer, request as httpRequest, type RequestListener, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { DOCUMENT_BYTES, fetchDocument, isDocumentAddress, isPublicAddress, publicLookup } from "./public-fetch";

describe("which addresses an assistant's details may be read from (spec 54.5)", () => {
  it("only the public internet", () => {
    for (const a of ["8.8.8.8", "151.101.1.140", "172.15.0.1", "172.32.0.1", "100.63.255.255", "2606:4700::6810:84e5", "2a00:1450:4001:81b::200e"]) expect(isPublicAddress(a), a).toBe(true);
    for (const a of [
      ...["127.0.0.1", "127.9.9.9", "0.0.0.0", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "192.0.2.1", "198.18.0.1", "224.0.0.1", "255.255.255.255"],
      ...["::", "::1", "fe80::1", "fe80::1%en0", "fc00::1", "fd12:3456::1", "ff02::1", "2001:db8::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:0:4136:e378::1"],
      ...["", "localhost", "8.8.8", "8.8.8.8 "],
    ])
      expect(isPublicAddress(a), a).toBe(false);
  });

  it("only an https address on a named host, written the usual way", () => {
    for (const a of ["https://chatgpt.com/oauth/client.json", "https://claude.ai/oauth/mcp-oauth-client-metadata", "https://a.example/x?v=2"]) expect(isDocumentAddress(a), a).toBe(true);
    for (const a of [
      "http://chatgpt.com/oauth/client.json",
      "https://chatgpt.com/",
      "https://chatgpt.com",
      "https://localhost/x",
      "https://127.0.0.1/x",
      "https://0x7f000001/x",
      "https://2130706433/x",
      "https://[::1]/x",
      "https://user@a.example/x",
      "https://user:pass@a.example/x",
      "https://a.example:8443/x",
      "https://a.example/x#part",
      "https://a.example/a/../x",
      "https://A.example/x",
      "https://a.example./x",
      "ftp://a.example/x",
      `https://a.example/${"x".repeat(500)}`,
      "not an address",
    ])
      expect(isDocumentAddress(a), a).toBe(false);
  });

  it("looks a name up once, hands on the addresses it checked, and refuses the name when one of them is private", async () => {
    const look = (found: { address: string; family: number }[], all: boolean) =>
      new Promise((done) => publicLookup((_host, _options, answer) => answer(null, found))("a.example", { all }, (error, address, family) => done(error ? (error as NodeJS.ErrnoException).code : [address, family])));
    const open = { address: "93.184.216.34", family: 4 };
    const inside = { address: "10.0.0.1", family: 4 };
    expect(await look([open], false)).toEqual(["93.184.216.34", 4]);
    expect(await look([open], true)).toEqual([[open], undefined]);
    expect(await look([open, inside], true)).toBe("ENOTPUBLIC");
    expect(await look([inside], false)).toBe("ENOTPUBLIC");
    expect(await look([], false)).toBe("ENOTPUBLIC");
  });
});

describe("reading the document", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((done) => (server ? (server.closeAllConnections(), server.close(() => done())) : done())));
  /** Reads https://a.example/details from a server on this computer that answers like this. */
  async function read(answer: RequestListener, timeoutMs = 5_000) {
    server = createServer(answer);
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    return fetchDocument("https://a.example/details", (address, options, done) => httpRequest({ ...options, lookup: undefined, host: "127.0.0.1", port, path: address.pathname }, done), timeoutMs);
  }
  const json = (body: string, headers: Record<string, string> = {}): RequestListener => (_req, res) => res.writeHead(200, { "content-type": "application/json", ...headers }).end(body);

  it("reads JSON and how long it may be kept", async () => {
    expect(await read(json('{"a":1}', { "cache-control": "public, max-age=300" }))).toEqual({ json: { a: 1 }, maxAge: 300 });
    expect(await read(json("{}", { "cache-control": "no-store, max-age=300" }))).toEqual({ json: {}, maxAge: 0 });
    expect(await read(json("{}", { "content-type": "application/client+json; charset=utf-8" }))).toEqual({ json: {}, maxAge: null });
  });

  it("follows no redirect, and takes nothing but JSON that says it is JSON", async () => {
    let asked = 0;
    const redirect: RequestListener = (_req, res) => (asked++, res.writeHead(302, { location: "/elsewhere", "content-type": "application/json" }).end("{}"));
    expect(await read(redirect)).toBe("bad");
    expect(asked).toBe(1);
    expect(await read(json("{}", { "content-type": "text/html" }))).toBe("bad");
    expect(await read(json("<html>"))).toBe("bad");
    expect(await read((_req, res) => res.writeHead(404, { "content-type": "application/json" }).end("{}"))).toBe("bad");
    expect(await read((_req, res) => res.writeHead(503, { "content-type": "application/json" }).end("{}"))).toBe("gone");
  });

  it("stops at 64 KB and when its time is up, also when a slow server keeps sending", async () => {
    expect(await read(json(JSON.stringify("x".repeat(DOCUMENT_BYTES - 2))))).toMatchObject({ maxAge: null });
    expect(await read(json(JSON.stringify("x".repeat(DOCUMENT_BYTES))))).toBe("bad");
    const drip: RequestListener = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const timer = setInterval(() => res.write(" "), 20);
      res.on("close", () => clearInterval(timer));
    };
    expect(await read(drip, 200)).toBe("gone");
    expect(await read(() => {}, 100)).toBe("gone");
  });

  it("never connects to a name that leads to this computer", async () => {
    let connected = false;
    server = createServer().on("connection", () => (connected = true));
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    // "localhost" stands for any public name whose DNS answers with an address of the network inside.
    expect(await fetchDocument("https://a.example/details", (_address, options, done) => httpsRequest(new URL(`https://localhost:${port}/details`), options, done))).toBe("bad");
    expect(connected).toBe(false);
  });
});
