#!/usr/bin/env node
/**
 * Does bunq still open a session for the Tricount app version the Worker claims
 * to be? Run weekly by `.github/workflows/tricount-canary.yml`, which opens an
 * issue when it fails — docs/import-export.md#reading-a-tricount-back.
 *
 * It imports the Worker's own `openSession`, so it tests the constants that
 * ship, and it stops at the handshake: that is where a retired version is
 * refused (422 "Please update your app"), and it needs no tricount link.
 */
import { webcrypto } from "node:crypto";
import { openSession } from "../apps/api/src/tricount.ts";

const pair = await webcrypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
);
const spki = Buffer.from(await webcrypto.subtle.exportKey("spki", pair.publicKey)).toString("base64");
const pem = `-----BEGIN PUBLIC KEY-----\n${spki.replace(/(.{64})/g, "$1\n").trim()}\n-----END PUBLIC KEY-----`;

// openSession swallows the reason, so a refusal is asked again by hand below.
const realFetch = globalThis.fetch;
let refusal = "";
globalThis.fetch = async (...args) => {
  const res = await realFetch(...args);
  if (!res.ok) refusal = `${res.status} ${(await res.clone().text()).slice(0, 300)}`;
  return res;
};

const session = await openSession(pem, webcrypto.randomUUID());
if (session) {
  console.log("tricount-canary: bunq opened a session");
} else {
  console.error(`tricount-canary: bunq refused the handshake — ${refusal || "unreadable reply"}`);
  console.error("Bump USER_AGENT in apps/api/src/tricount.ts to a version other Tricount clients send.");
  process.exit(1);
}
