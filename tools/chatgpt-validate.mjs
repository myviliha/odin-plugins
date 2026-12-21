#!/usr/bin/env node
/**
 * Check a ChatGPT workspace archive against every rule OpenAI documents for package validation, before anyone uploads it
 * (developers.openai.com/plugins/deploy/submission-errors). ChatGPT's own dialog says only "Check the plugin manifest and required
 * files"; this names the rule, by OpenAI's own error code.
 *
 *   node tools/chatgpt-validate.mjs odin-chatgpt-plugin-1.0.1.zip     exits 1 and lists each failed rule
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CATEGORIES = ["Productivity", "Creativity", "Developer Tools", "Business & Operations", "Data & Analytics", "Communication", "Education & Research", "Security"];
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const oneLine = (s) => typeof s === "string" && !/[\r\n]/.test(s);
const https = (s) => typeof s === "string" && /^https:\/\//.test(s);

/** The rules over a list of archive entry names. */
export function checkEntries(names) {
  const errors = [];
  if (names.length === 0) errors.push("archive_empty");
  if (names.length > 5000) errors.push("archive_too_many_entries");
  const seen = new Set();
  for (const raw of names) {
    const n = raw.replace(/\/$/, "");
    if (n === "") errors.push("archive_member_path_empty");
    if (n !== n.trim()) errors.push(`archive_member_path_has_outer_whitespace: ${raw}`);
    if (n.includes("\\")) errors.push(`archive_member_path_has_backslash: ${raw}`);
    if (n.startsWith("/")) errors.push(`archive_member_path_absolute: ${raw}`);
    const parts = n.split("/");
    if (parts.some((p) => p === "")) errors.push(`archive_member_path_has_empty_segment: ${raw}`);
    if (parts.includes("..")) errors.push(`archive_member_path_has_parent_segment: ${raw}`);
    if (parts.length > 20) errors.push(`archive_member_path_too_deep: ${raw}`);
    const key = n.normalize("NFKC").toLowerCase();
    if (seen.has(key)) errors.push(`archive_member_path_duplicate: ${raw}`);
    seen.add(key);
  }
  // a plugin root at the archive root, or in exactly one top-level directory with no sibling files
  const tops = new Set(names.map((n) => n.split("/")[0]));
  if (!names.includes("plugin.json") && tops.size === 1) errors.push("plugin_root_in_directory: put plugin.json at the archive root");
  return errors;
}

function pngSize(buf) {
  if (buf.length < 24 || buf.toString("latin1", 1, 4) !== "PNG") return null;
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

function checkImage(dir, rel, field, errors) {
  if (typeof rel !== "string" || rel === "") return void errors.push(`declared_asset_path_empty: ${field}`);
  if (!rel.startsWith("./")) errors.push(`branding_asset_path_missing_root_prefix: ${field}`);
  if (rel.includes("..")) errors.push(`declared_asset_path_unsafe: ${field}`);
  const file = join(dir, rel);
  if (!existsSync(file) || !statSync(file).isFile()) return void errors.push(`declared_asset_file_missing: ${field} ${rel}`);
  const ext = rel.split(".").pop().toLowerCase();
  if (!["png", "jpg", "jpeg", "webp", "svg"].includes(ext)) return void errors.push(`image_file_format_unsupported: ${rel}`);
  const buf = readFileSync(file);
  if (buf.length > 5 * 1024 * 1024) errors.push(`image_file_too_large: ${rel}`);
  if (ext === "png") {
    const size = pngSize(buf);
    if (!size) errors.push(`raster_image_extension_content_mismatch: ${rel}`);
    else {
      if (size[0] !== size[1]) errors.push(`raster_image_not_square: ${rel}`);
      if (size[0] < 48) errors.push(`raster_image_dimensions_too_small: ${rel}`);
      if (size[0] > 4096) errors.push(`raster_image_dimensions_too_large: ${rel}`);
    }
  }
  if (ext === "svg") {
    const text = buf.toString("utf8");
    if (!/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/.test(text)) return void errors.push(`svg_root_element_invalid: ${rel}`);
    const vb = text.match(/viewBox\s*=\s*"([^"]*)"/);
    const w = text.match(/<svg[^>]*\swidth\s*=\s*"([^"]*)"/);
    const h = text.match(/<svg[^>]*\sheight\s*=\s*"([^"]*)"/);
    let dims = null;
    if (vb) dims = vb[1].trim().split(/[\s,]+/).slice(2).map(Number);
    else if (w && h) dims = [w[1], h[1]].map((v) => (/^\d+(\.\d+)?$/.test(v) ? Number(v) : NaN));
    if (!dims || dims.length !== 2) errors.push(`svg_dimensions_missing: ${rel}`);
    else if (dims.some(Number.isNaN)) errors.push(`svg_dimensions_not_numeric: ${rel}`);
    else if (dims[0] !== dims[1]) errors.push(`svg_dimensions_not_square: ${rel}`);
    else if (dims[0] < 48) errors.push(`svg_dimensions_too_small: ${rel}`);
  }
}

/** The rules over an extracted plugin folder. */
export function checkPlugin(dir) {
  const errors = [];
  const read = (rel) => {
    try {
      return JSON.parse(readFileSync(join(dir, rel), "utf8"));
    } catch (e) {
      errors.push(`${rel === "plugin.json" ? "plugin_manifest" : "mcp_manifest"}_${existsSync(join(dir, rel)) ? "json_malformed" : "missing"}: ${rel}`);
      return null;
    }
  };
  const m = read("plugin.json");
  if (m && (typeof m !== "object" || Array.isArray(m))) errors.push("plugin_manifest_root_not_object");
  else if (m) {
    if (typeof m.name !== "string" || !m.name) errors.push("plugin_name_missing");
    else if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(m.name)) errors.push("plugin_name_format");
    if (typeof m.version !== "string") errors.push(m.version === undefined ? "plugin_version_missing" : "plugin_version_wrong_type");
    else if (!SEMVER.test(m.version)) errors.push("plugin_version_not_semver");
    else if (m.version.length > 64) errors.push("plugin_version_too_long");
    if (typeof m.description !== "string" || !m.description) errors.push("plugin_description_missing");
    if (!m.author || typeof m.author.name !== "string" || !m.author.name) errors.push("plugin_author_name_missing");
    if (m.homepage !== undefined && !https(m.homepage)) errors.push("plugin_homepage_format");
    if (m.mcpServers !== undefined && m.mcpServers !== "./.mcp.json") errors.push("plugin_mcp_path_unsupported: portable packages use root mcp.json and no mcpServers field");
    const ui = m.extensions?.["com.openai"]?.interface;
    if (!ui || typeof ui !== "object") errors.push("plugin_interface_missing");
    else {
      const need = (k, max) => {
        if (typeof ui[k] !== "string" || ui[k].trim() === "") errors.push(`plugin_${k}_missing`);
        else if (ui[k].length > max) errors.push(`plugin_${k}_too_long`);
        else if (k !== "longDescription" && !oneLine(ui[k])) errors.push(`plugin_${k}_not_one_line`);
      };
      need("displayName", 80);
      need("shortDescription", 240);
      need("longDescription", 4000);
      need("developerName", 120);
      if (ui.category !== undefined && !CATEGORIES.includes(ui.category)) errors.push(`plugin_category_unknown: ${ui.category}`);
      if (ui.capabilities !== undefined && (!Array.isArray(ui.capabilities) || ui.capabilities.length > 20 || ui.capabilities.some((c) => typeof c !== "string" || !c || c.length > 120))) errors.push("plugin_capabilities_invalid");
      const prompts = [].concat(ui.defaultPrompt ?? []);
      if (prompts.length > 3) errors.push("plugin_default_prompt_too_many");
      if (prompts.some((p) => typeof p !== "string" || !p || p.length > 512 || !oneLine(p))) errors.push("plugin_default_prompt_invalid");
      for (const k of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) if (ui[k] !== undefined && !https(ui[k])) errors.push(`plugin_${k}_format`);
      for (const k of ["brandColor", "brandColorDark"]) if (ui[k] !== undefined && !/^#[0-9A-Fa-f]{6}$/.test(ui[k])) errors.push(`plugin_${k}_format`);
      checkImage(dir, ui.logo, "interface.logo", errors);
      checkImage(dir, ui.composerIcon, "interface.composerIcon", errors);
    }
  }
  const mcp = existsSync(join(dir, "mcp.json")) ? read("mcp.json") : null;
  if (mcp) {
    if (!mcp.mcpServers) errors.push("mcp_servers_missing");
    else if (typeof mcp.mcpServers !== "object" || Array.isArray(mcp.mcpServers)) errors.push("mcp_servers_wrong_type");
    else
      for (const [name, s] of Object.entries(mcp.mcpServers)) {
        if (!name.trim()) errors.push("mcp_server_name_empty");
        if (!s || typeof s !== "object") errors.push("mcp_server_wrong_type");
        else {
          if (!s.type) errors.push(`mcp_server_type_missing: ${name} (portable MCP declares a transport type)`);
          const a = s.extensions?.["com.openai"]?.auth;
          if (!a || !a.type) errors.push(`mcp_auth_incomplete: ${name} has no auth.type`);
          else if (a.type === "oauth" || a.type === "mixed") {
            for (const k of ["authorizationUrl", "tokenUrl"]) if (!https(a[k])) errors.push(`mcp_auth_incomplete: ${name} needs an https ${k}`);
            if (!a.client?.mode) errors.push(`mcp_auth_incomplete: ${name} needs client.mode`);
            else if (a.client.mode === "dcr" && !https(a.registrationUrl)) errors.push(`mcp_auth_incomplete: ${name} dcr needs registrationUrl`);
            else if (a.client.mode === "provided" && !a.client.clientId) errors.push(`mcp_auth_incomplete: ${name} provided needs client.clientId`);
          }
        }
      }
  }
  // The workspace copy's link to a registered MCP app (tested 18 Dec 2026: the id with a "plugin_" prefix is refused at upload).
  const apps = m?.extensions?.["com.openai"]?.apps;
  if (apps !== undefined) {
    if (apps !== "./.app.json") errors.push("app_manifest_path_unsupported: apps must be ./.app.json");
    else if (!existsSync(join(dir, ".app.json"))) errors.push("app_manifest_missing: .app.json");
    else {
      let a = null;
      try {
        a = JSON.parse(readFileSync(join(dir, ".app.json"), "utf8"));
      } catch {
        errors.push("app_manifest_json_malformed: .app.json");
      }
      const list = a && a.apps && typeof a.apps === "object" ? Object.entries(a.apps) : null;
      if (a && (!list || list.length === 0)) errors.push("app_manifest_apps_missing: .app.json has no apps");
      for (const [alias, v] of list ?? []) {
        const id = v?.id;
        if (typeof id !== "string" || !id) errors.push(`app_id_missing: ${alias}`);
        else if (id.startsWith("plugin_")) errors.push(`app_id_has_plugin_prefix: ${alias} (use ${id.replace(/^plugin_/, "")})`);
        else if (!/^(asdk_app_|connector_|templated_apps_)[A-Za-z0-9_]+$/.test(id)) errors.push(`app_id_format: ${alias} ${id}`);
      }
    }
  }
  const skills = existsSync(join(dir, "skills")) ? readdirSync(join(dir, "skills"), { withFileTypes: true }) : [];
  const dirs = skills.filter((d) => d.isDirectory());
  if (dirs.length === 0 && !mcp) errors.push("plugin_runtime_surface_missing: needs a valid skill or an MCP server");
  for (const d of dirs) {
    if (d.name.startsWith(".")) errors.push(`skill_directory_hidden: ${d.name}`);
    const f = join(dir, "skills", d.name, "SKILL.md");
    if (!existsSync(f)) {
      errors.push(`skill_manifest_missing: ${d.name}`);
      continue;
    }
    const text = readFileSync(f, "utf8");
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    if (!fm) {
      errors.push(`skill_frontmatter_missing_or_unclosed: ${d.name}`);
      continue;
    }
    const name = fm[1].match(/^name:\s*(.+)$/m)?.[1]?.trim();
    const desc = fm[1].match(/^description:\s*(.+)$/m)?.[1]?.trim();
    if (!name) errors.push(`skill_name_missing: ${d.name}`);
    if (!desc) errors.push(`skill_description_missing: ${d.name}`);
    else if (desc.length > 1024) errors.push(`skill_description_too_long: ${d.name} (${desc.length})`);
    if (!fm[2].trim()) errors.push(`skill_body_empty: ${d.name}`);
    if (m?.name && name && `${m.name}:${name}`.length > 64) errors.push("skill_identity_too_long");
  }
  return errors;
}

/** Validate a ZIP: its entries, then its contents. */
export function checkZip(zip) {
  const names = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).split("\n").filter(Boolean);
  const errors = checkEntries(names);
  const dir = mkdtempSync(join(tmpdir(), "odin-validate-"));
  try {
    execFileSync("unzip", ["-q", zip, "-d", dir]);
    errors.push(...checkPlugin(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return errors;
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  const zip = process.argv[2];
  if (!zip) {
    console.error("usage: node tools/chatgpt-validate.mjs <archive.zip>");
    process.exit(2);
  }
  const errors = checkZip(resolve(zip));
  if (errors.length === 0) console.log("no documented rule is broken");
  else {
    console.log(`${errors.length} documented rule(s) broken:`);
    for (const e of errors) console.log(`  ${e}`);
    process.exit(1);
  }
}
