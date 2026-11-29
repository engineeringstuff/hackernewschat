import { generateKeyPairSync } from "node:crypto";

const args = process.argv.slice(2);
const envOutput = args.includes("--env");
const subjectIndex = args.indexOf("--subject");
const subject = subjectIndex === -1 ? "mailto:hello@hackandchat.com" : args[subjectIndex + 1];

if (!subject) {
  console.error("Missing value for --subject");
  process.exit(1);
}

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const jwk = privateKey.export({ format: "jwk" });

if (!jwk.x || !jwk.y || !jwk.d) {
  console.error("Failed to generate a VAPID key pair.");
  process.exit(1);
}

const publicKey = Buffer.concat([
  Buffer.from([4]),
  Buffer.from(jwk.x, "base64url"),
  Buffer.from(jwk.y, "base64url")
]).toString("base64url");

if (envOutput) {
  console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
  console.log(`VAPID_PRIVATE_KEY=${jwk.d}`);
  console.log(`VAPID_SUBJECT=${subject}`);
} else {
  console.log(
    JSON.stringify(
      {
        VAPID_PUBLIC_KEY: publicKey,
        VAPID_PRIVATE_KEY: jwk.d,
        VAPID_SUBJECT: subject
      },
      null,
      2
    )
  );
}
