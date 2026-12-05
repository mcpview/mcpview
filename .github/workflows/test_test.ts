import { assert, assertEquals } from "@std/assert";
import { parse } from "@std/yaml";

interface Step {
  uses?: string;
  run?: string;
  with?: Record<string, string>;
}

interface Job {
  uses?: string;
  needs?: string | string[];
  if?: string;
  steps?: Step[];
  strategy?: { matrix: { package: string[] } };
}

interface Workflow {
  on: Record<string, { branches?: string[] } | null>;
  jobs: Record<string, Job>;
}

function workflow(name: string): Workflow {
  return parse(
    Deno.readTextFileSync(new URL(`./${name}.yml`, import.meta.url)),
  ) as Workflow;
}

Deno.test("la CI couvre les PR, main et les appels du workflow de publication", () => {
  const tests = workflow("test");
  assert("pull_request" in tests.on);
  assertEquals(tests.on.push?.branches, ["main"]);
  assert("workflow_call" in tests.on);

  const steps = Object.values(tests.jobs).flatMap((job) => job.steps ?? []);
  assert(steps.some((step) => step.run === "deno fmt --check"));
  assert(steps.some((step) => step.run === "deno lint"));
  const publish = workflow("publish");
  const versions = Object.values(publish.jobs)
    .flatMap((job) => job.steps ?? [])
    .filter((step) => step.uses === "denoland/setup-deno@v2")
    .map((step) => step.with?.["deno-version"]);
  assert(versions.length > 0);
  for (
    const step of steps.filter((step) =>
      step.uses?.startsWith("denoland/setup-deno@")
    )
  ) {
    assertEquals(step.with?.["deno-version"], versions[0]);
  }
});

Deno.test("la matrice exécute check et test pour tous les membres du workspace", () => {
  const root = new URL("../../deno.json", import.meta.url);
  const members: string[] = JSON.parse(Deno.readTextFileSync(root)).workspace;
  const job = workflow("test").jobs.packages;
  assertEquals(
    job.strategy?.matrix.package.toSorted(),
    members.map((member) => member.replace(/^\.\//, "")).toSorted(),
  );
  for (const member of members) {
    const config = JSON.parse(
      Deno.readTextFileSync(new URL(`${member}/deno.json`, root)),
    );
    for (const task of ["check", "test"]) {
      assert(task in config.tasks, `${member} ne déclare pas ${task}`);
      assert(job.steps?.some((step) => step.run === `deno task ${task}`));
    }
  }
});

Deno.test("chaque publication attend les tests réutilisés depuis le même commit", () => {
  const publish = workflow("publish");
  assertEquals(publish.jobs.tests?.uses, "./.github/workflows/test.yml");
  assertEquals(publish.jobs.tests.if, undefined);
  for (const [name, job] of Object.entries(publish.jobs)) {
    if (!name.startsWith("publish-")) continue;
    const needs = typeof job.needs === "string" ? [job.needs] : job.needs ?? [];
    assert(
      needs.includes("tests"),
      `${name} peut publier sans attendre les tests`,
    );
    assertEquals(
      job.if,
      undefined,
      `${name} doit conserver la condition de succès par défaut`,
    );
  }
});

Deno.test("un paquet qui dépend de contracts publie après lui sur npm et JSR", () => {
  const publish = workflow("publish");
  const root = new URL("../../", import.meta.url);
  const jsrSteps = (publish.jobs["publish-jsr"].steps ?? []).map((step) =>
    step.run ?? ""
  );
  const jsrIndex = (dir: string) =>
    jsrSteps.findIndex((run) => run === `cd packages/${dir} && deno publish`);
  const dependents: string[] = [];
  for (const dir of ["server", "compose", "bridge", "create"]) {
    const config = JSON.parse(
      Deno.readTextFileSync(new URL(`packages/${dir}/deno.json`, root)),
    );
    if (!("@mcpview/contracts" in (config.imports ?? {}))) continue;
    dependents.push(dir);
    const job = publish.jobs[`publish-npm-${dir}`];
    const needs = typeof job.needs === "string" ? [job.needs] : job.needs ?? [];
    assert(
      needs.includes("publish-npm-view-family"),
      `publish-npm-${dir} peut publier avant @mcpview/contracts`,
    );
    assert(
      jsrIndex(dir) > jsrIndex("view-contracts"),
      `${dir} publie avant contracts sur JSR`,
    );
    assert(jsrIndex("view-contracts") >= 0);
  }
  assert(
    dependents.includes("compose"),
    "compose dépend de @mcpview/contracts",
  );
});
