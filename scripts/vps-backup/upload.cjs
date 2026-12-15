// Upload one backup to private Backblaze storage, then read it back and compare.
const { createHash } = require("node:crypto");
const { createReadStream, statSync } = require("node:fs");
const { basename } = require("node:path");
const { S3Client, PutObjectCommand, GetObjectCommand } = require("/opt/Vivitel/backend/node_modules/@aws-sdk/client-s3");

const digest = async (stream) => {
  const hash = createHash("sha256");
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
};

(async () => {
  const file = process.argv[2];
  const { B2_REGION, B2_ENDPOINT, B2_BUCKET_REPORTS, B2_REPORTS_KEY_ID, B2_REPORTS_APP_KEY } = process.env;
  const client = new S3Client({
    region: B2_REGION,
    endpoint: B2_ENDPOINT,
    forcePathStyle: true,
    credentials: { accessKeyId: B2_REPORTS_KEY_ID, secretAccessKey: B2_REPORTS_APP_KEY }
  });
  const target = { Bucket: B2_BUCKET_REPORTS, Key: `database-backups/${basename(file)}` };
  const expected = await digest(createReadStream(file));
  await client.send(new PutObjectCommand({
    ...target,
    Body: createReadStream(file),
    ContentLength: statSync(file).size,
    ServerSideEncryption: "AES256"
  }));
  const saved = await digest((await client.send(new GetObjectCommand(target))).Body);
  if (saved !== expected) throw new Error("The uploaded backup does not match the local one.");
  console.log(`Uploaded and verified ${target.Bucket}/${target.Key}`);
})().catch((error) => {
  console.error("Backup upload failed:", error.name, error.message);
  process.exit(1);
});
