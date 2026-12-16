/**
 * This computer, and where a session is on it (Suman 2026-12-11: folders are linked to projects per machine). Two small things:
 *
 *   machineId()      a random id made once and kept in ~/.config/viliha/machine-id (VILIHA_MACHINE_FILE moves it). It is not derived
 *                    from the person, the computer or anything on it; ODIN registers it under the person's account the first time it
 *                    is sent, with the computer's name, so one person's computers are told apart.
 *   folderHashes()   a sha256 of the session folder's path and of each parent's (the folder's own first), stopping before the home
 *                    folder, the temporary folder and the root. A path never leaves the machine: ODIN matches the hashes against the
 *                    folders the person linked to a project on this machine.
 * Standard library only; nothing here throws.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const machineFile = (env = process.env) => env.VILIHA_MACHINE_FILE || process.env.VILIHA_MACHINE_FILE || join(homedir(), ".config", "viliha", "machine-id");

/** The machine's id (24 hex characters), made on first use; null when it cannot be kept (the session then follows its folder). */
export function machineId(env = process.env) {
  const path = machineFile(env);
  try {
    const kept = readFileSync(path, "utf8").trim();
    if (/^[A-Za-z0-9-]{16,64}$/.test(kept)) return kept;
  } catch {
    // none yet
  }
  const id = randomBytes(12).toString("hex");
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${id}\n`, { mode: 0o600 });
    return id;
  } catch {
    return null;
  }
}

/** The computer's name for the person to recognise it by ("Sam's MacBook"), without a trailing .local. */
export function hostName() {
  try {
    const name = hostname().replace(/\.local$/i, "").slice(0, 120);
    // a network address is not a name a person recognises: some networks hand a computer its address as its hostname
    return name && !/^[0-9.]+$|^[0-9a-f:]+:[0-9a-f:]*$/i.test(name) ? name : null;
  } catch {
    return null;
  }
}

/** The hashes of a folder and its parents, the folder's own first; none for the home, temporary or root folder. */
export function folderHashes(dir, { home = homedir(), tmp = tmpdir(), max = 12 } = {}) {
  if (typeof dir !== "string" || !dir) return [];
  const out = [];
  let d = resolve(dir);
  while (out.length < max) {
    if (d === home || d === tmp || dirname(d) === d) break;
    out.push(createHash("sha256").update(d).digest("hex"));
    d = dirname(d);
  }
  return out;
}
