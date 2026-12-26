// How an assistant asks for access (spec 54.5, RFC 8414).
export { preflight as OPTIONS } from "@/lib/server/http";
export { authorizationServer as GET } from "@/lib/server/oauth-metadata";

export const dynamic = "force-dynamic";
