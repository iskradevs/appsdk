import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "../internal/appapi/profile.json");
const target = resolve(root, "src/app-api-profile.generated.ts");
const profile = JSON.parse(await readFile(source, "utf8"));
const expected = `/* Сгенерировано из services/apps/internal/appapi/profile.json. Не редактировать вручную. */\nexport const appApiProfile = Object.freeze(${JSON.stringify(profile, null, 2)} as const);\n`;
if (process.argv.includes("--check")) {
  if ((await readFile(target, "utf8").catch(() => "")) !== expected) {
    throw new Error(`${target} не синхронизирован с ${source}`);
  }
} else {
  await writeFile(target, expected);
}
