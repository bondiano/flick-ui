// The same argument stream goes through the Lean executable and the two
// compiled Flick applications. Preserve every subsequence of each long case
// so failures can be reduced without invoking a compiler during shrinking.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL(".", import.meta.url));
const model = ".lake/build/bin/model";
function run(binary, args) {
  const result = spawnSync(binary, args, { cwd, encoding: "utf8", maxBuffer: 8 << 20 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${binary} failed (${result.signal ?? result.status})\n${result.stderr}`);
  }
  return result.stdout.trimEnd();
}

const traces = new Set([""]);
for (let depth = 1; depth <= 3; depth++) {
  for (const prefix of [...traces]) {
    for (const action of "irfcxs") traces.add(prefix + action);
  }
}
function subsequences(trace) {
  let cases = new Set([""]);
  for (const action of trace) {
    for (const prefix of [...cases]) cases.add(prefix + action);
  }
  return [...cases].sort((a, b) => a.length - b.length);
}
for (const trace of ["iibifb", "iiiiiffi", "rifiricx", "ixcfic", "iriifff", "isisic"]) {
  for (const sample of subsequences(trace)) traces.add(sample);
}
const inputs = [..."elqpzn"].flatMap(key => [...traces].map(trace => key + trace));

function table(output) {
  const lines = output.split(/\r?\n/);
  assert.equal(lines.length, inputs.length, "missing or extra observations");
  return new Map(lines.map((line, i) => {
    const [input, ...fields] = line.split("/");
    assert.equal(input, inputs[i], "out-of-order trace");
    assert.equal(fields.length, 9, "malformed observation");
    return [input, fields.join("/")];
  }));
}

function mismatch(target, expected, actual) {
  const differs = key => actual.get(key) !== expected.get(key);
  const witness = inputs.findLast(differs);
  if (!witness) return;
  const [policy, ...actions] = witness;
  const minimal = subsequences(actions).map(seq => policy + seq).find(differs);
  return `${target} diverged at ${witness}, shortest failing subsequence ${minimal}: ` +
    `Lean=${expected.get(minimal)}, ${target}=${actual.get(minimal)}`;
}

console.log(run(model, []));
const expected = table(run(model, inputs));
for (const target of ["vm", "js"]) {
  const actual = table(run("flick", [
    "run", "--project", "runner", "--target", target, "--quiet", "--offline",
    "--warnings-as-errors", "--", ...inputs,
  ]));
  const diff = mismatch(target, expected, actual);
  if (diff) throw new Error(diff);
  console.log(`${target}: ${inputs.length} traces match Lean`);

  // Inject one spurious second exhaust start. Search the longer case first
  // to make the test exercise shrinking as well as comparison.
  const seeded = new Map(actual);
  for (const key of ["eii", "eiiiiiffi"]) {
    const fields = seeded.get(key).split("/");
    fields[4] += ",2";
    seeded.set(key, fields.join("/"));
  }
  const diagnostic = mismatch(target, expected, seeded);
  assert.match(diagnostic, /shortest failing subsequence eii:/);
  console.log("Seeded control:", diagnostic);
}
