"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const LOCK_PATH = path.join(ROOT, "runtime-source-lock.json");
const EXPECTED = Object.freeze({
  schemaVersion: "1",
  sourceRepository: "kinoko34077/japanese-orthography",
  coreCommit: "bd4a4dfaf5259c8ef38824a3da2c31e4af919dc1",
  artifactPath: "runtime",
  runtimeSemanticsVersion: "1"
});
const EXPECTED_FILES = Object.freeze([
  { path: "transform-shared.js", upstreamPath: "runtime/transform-shared.js", gitBlob: "0ddb8b08b73f718b4f9eec76fcc132884a7f8789", byteLength: 60773 },
  { path: "transform-engine.js", upstreamPath: "runtime/transform-engine.js", gitBlob: "9ed98ce3b8075828ee431ef30cfa7d9bcdd31f49", byteLength: 107309, requires: ["transform-shared"] },
  { path: "structured-dictionary.js", upstreamPath: "runtime/structured-dictionary.js", gitBlob: "21d9c1bc17b7ceadf29630d10ac3f905b2047883", byteLength: 21805 }
]);

const fail = (message) => { throw new Error(message); };
const equal = (actual, expected, label) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
};
const gitBlob = (payload) => crypto.createHash("sha1")
  .update(Buffer.from(`blob ${payload.byteLength}\0`))
  .update(payload)
  .digest("hex");

// Historical resolver snapshot remains byte-identical. Admit only this
// explicitly reviewed combination with the independently pinned runtime.
const RESOLVER_COMPATIBILITY = Object.freeze({
  "coreCommit": "21f4cb0d0fcf29a6327a7ac36a54bd41f524079c",
  "externalRuntimeDependencies": [
    {
      "consumerPath": "transform-shared.js",
      "upstreamPath": "runtime/transform-shared.js",
      "gitBlob": "24518621cb7816f8daee6bc67911a14bed74cac6"
    }
  ]
});

function verifySharedRuntime(){
  const lock = JSON.parse(fs.readFileSync(LOCK_PATH, "utf8"));
  for (const [field, expected] of Object.entries(EXPECTED)) equal(lock[field], expected, `lock.${field}`);
  equal(lock.files, EXPECTED_FILES, "lock.files");
  equal(lock.resolverSnapshotCompatibility, RESOLVER_COMPATIBILITY, "lock.resolverSnapshotCompatibility");
  const payloads=new Map();
  for (const expected of EXPECTED_FILES) {
    const payload = fs.readFileSync(path.join(ROOT, expected.path));
    equal(payload.byteLength, expected.byteLength, `${expected.path}.byteLength`);
    equal(gitBlob(payload), expected.gitBlob, `${expected.path}.gitBlob`);
    payloads.set(expected.path,payload);
  }
  return payloads;
}

function loadResolverSharedRuntime(resolverLock){
  equal(resolverLock.sourceRepository,EXPECTED.sourceRepository,"resolver source repository");
  equal(resolverLock.coreCommit,RESOLVER_COMPATIBILITY.coreCommit,"resolver snapshot origin");
  equal(resolverLock.externalRuntimeDependencies,RESOLVER_COMPATIBILITY.externalRuntimeDependencies,"historical runtime provenance");
  return verifySharedRuntime().get("transform-shared.js");
}
module.exports={verifySharedRuntime,loadResolverSharedRuntime};
if(require.main===module){
  try {
    verifySharedRuntime();
    console.log(`PASS canonical shared runtime -> ${EXPECTED.coreCommit}`);
  } catch (error) {
    console.error(`FAIL canonical shared runtime: ${error.message}`);
    process.exitCode = 1;
  }
}
