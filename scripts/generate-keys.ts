import { generateKeyPairSync, randomUUID } from 'node:crypto';

// Prints a fresh Ed25519 key pair for signing access tokens. Paste the values into your host's
// environment or your local .env. Never commit them.
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const oneLine = (pem: string) => pem.trim().replace(/\n/g, '\\n');

console.log(
  `JWT_PRIVATE_KEY="${oneLine(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())}"`,
);
console.log(
  `JWT_PUBLIC_KEY="${oneLine(publicKey.export({ type: 'spki', format: 'pem' }).toString())}"`,
);
console.log(`JWT_KEY_ID="${randomUUID()}"`);
