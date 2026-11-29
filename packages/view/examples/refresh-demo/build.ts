/// <reference lib="deno.ns" />
/**
 * Bundle `src/view.ts` into one self-contained `dist/index.html`.
 *
 * Run:
 *   deno run --allow-read --allow-write --allow-run packages/view/examples/refresh-demo/build.ts
 */

const here = new URL("./", import.meta.url);

const bundle = await new Deno.Command(Deno.execPath(), {
  args: ["bundle", "--platform=browser", new URL("src/view.ts", here).pathname],
  stdout: "piped",
  stderr: "inherit",
}).output();
if (!bundle.success) Deno.exit(bundle.code);

// A literal "</script" inside the bundle would end the inline element early.
const script = new TextDecoder().decode(bundle.stdout).replace(/<\/script/gi, "<\\/script");

const html = `<!doctype html>
<html lang="fr">
<meta charset="utf-8">
<title>Stock de démonstration</title>
<body style="font-family:system-ui;margin:12px">
<div id="value" style="font-size:22px">en attente…</div>
<div>état : <span id="status">à jour</span></div>
<div>le chat permet de rappeler l'outil : <span id="host">?</span></div>
<button id="refresh" type="button">Relire</button>
<ul id="log" style="font-size:12px;padding-left:16px"></ul>
<script type="module">
${script}
</script>
</body>
</html>
`;

await Deno.mkdir(new URL("dist/", here), { recursive: true });
await Deno.writeTextFile(new URL("dist/index.html", here), html);
console.log(`[build] dist/index.html: ${html.length} characters`);
