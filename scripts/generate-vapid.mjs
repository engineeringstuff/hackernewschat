import { generateKeyPairSync } from "node:crypto";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwk = privateKey.export({ format: "jwk" });
const raw = Buffer.concat([
  Buffer.from([4]),
  Buffer.from(jwk.x, "base64url"),
  Buffer.from(jwk.y, "base64url")
]);

console.log(
  JSON.stringify(
    {
      VAPID_PUBLIC_KEY: raw.toString("base64url"),
      VAPID_PRIVATE_KEY: jwk.d,
      VAPID_SUBJECT: "mailto:hello@hackernewschat.com"
    },
    null,
    2
  )
);
