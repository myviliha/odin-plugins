import assert from "node:assert/strict";
import { test } from "node:test";
import { scanRepo } from "./build.mjs";
import { nestEndpoints, nestSettings } from "./nest.mjs";
import { endpointsOf } from "./routes.mjs";

const MAIN = `import { NestFactory } from '@nestjs/core';
async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api', { exclude: ['health', { path: 'metrics', method: RequestMethod.GET }] });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
}`;
const BEANS = `import { Controller, Get, Post } from '@nestjs/common';
@Controller('beans')
@UseGuards(SignedIn)
export class BeansController extends Base({ of: Bean }) {
  constructor(private readonly beans: BeansService) {}
  @Get() @Public() all() { return this.beans.all({ get: 1 }); }
  @Get(':id')
  one(@Param('id') id: string, @Query() q: BeanQuery) { return \`\${id}\`; }
  @Post(['roast', 'grind']) @Version('2')
  async work(@Body() body: Work): Promise<Bean[]> { if (body) { return []; } }
  // @Delete('gone') was here
  @Delete(ROUTES.bean) drop() {}
}
`;
const said = (list) => list.map((e) => `${e.method} ${e.path}${e.auth ? " guarded" : ""}`);

test("the endpoints of a NestJS controller have the program's prefix and version, and say whether a guard stands before them", () => {
  const set = nestSettings(MAIN);
  assert.deepEqual(set, { prefix: "api", except: ["health", "metrics"], version: { by: ["1"], prefix: "v" }, guarded: false });
  assert.deepEqual(said(nestEndpoints(BEANS, set)), ["GET /api/v1/beans", "GET /api/v1/beans/:id guarded", "POST /api/v2/beans/roast guarded", "POST /api/v2/beans/grind guarded", "DELETE /api/v1/beans/:unknown guarded"]);
  assert.deepEqual(said(nestEndpoints(BEANS)).slice(0, 2), ["GET /beans", "GET /beans/:id guarded"], "where no program is known, its own path");
  assert.deepEqual(said(nestEndpoints("@Controller()\nexport class H { @Get('health') ok() {} }", set)), ["GET /v1/health"], "left without the prefix, it keeps its version");
  assert.deepEqual(said(nestEndpoints("@Controller({ path: ['a', 'b'], version: '3' })\nexport class H { @Sse('live') live() {} }", set)), ["GET /api/v3/a/live", "GET /api/v3/b/live"]);
  assert.equal(nestSettings("const app = express();"), null);
  assert.equal(nestSettings("NestFactory.create(A); app.enableVersioning({ type: VersioningType.HEADER, header: 'v' });").version, null);
  assert.deepEqual(nestEndpoints("class Controller {}", set), []);
});

test("a gRPC service's calls are endpoints", () => {
  const text = 'syntax = "proto3";\npackage cafe.v1;\n/* rpc Old (A) returns (B); */\nservice Beans {\n  rpc Roast (Bean) returns (Bean);\n  rpc Watch(Bean) returns (stream Bean) {}\n}\nservice Cups { rpc Fill (Cup) returns (Cup); }';
  assert.deepEqual(endpointsOf("cafe.proto", text).map((e) => [e.method, e.path, e.line]), [["RPC", "/cafe.v1.Beans/Roast", 5], ["RPC", "/cafe.v1.Beans/Watch", 6], ["RPC", "/cafe.v1.Cups/Fill", 8]]);
});

test("a page's call meets its NestJS endpoint, and two apps with the same address are two", () => {
  const files = {
    "apps/api/package.json": "{}", "apps/api/src/main.ts": MAIN, "apps/api/src/beans.controller.ts": BEANS,
    "apps/web/package.json": "{}", "apps/web/app/page.tsx": "export default () => fetch(`/api/v1/beans`);", "apps/web/app/shop/page.tsx": "export default () => null;",
    "apps/back/package.json": "{}", "apps/back/app/page.tsx": "export default () => null;",
  };
  const fact = (_, p) => (files[p] === undefined ? null : { size: files[p].length, mtime: "2027-01-01T00:00:00.000Z", hash: p, text: files[p] });
  const { items } = scanRepo("/x/cafe", "cafe", { list: () => Object.keys(files).sort(), read: fact });
  const of = (kind) => items.filter((i) => i.kind === kind).map((i) => i.title);
  assert.deepEqual(of("screen"), ["/ (apps/back)", "/ (apps/web)", "/shop"]);
  assert.equal(items.find((i) => i.title === "/shop").id, "code:cafe/screen:/shop", "an address of its own keeps its name");
  assert.ok(of("endpoint").includes("GET /api/v1/beans"), of("endpoint").join());
  assert.deepEqual(items.find((i) => i.path === "apps/web/app/page.tsx" && i.kind === "code").links.filter((l) => l.kind === "calls"), [{ to: "code:cafe/route:GET /api/v1/beans", kind: "calls", sure: "inferred" }]);
});

test("the program nearest a file serves it, and one that answers no path changes none (ODIN-1169)", () => {
  const scan = (files) => scanRepo("/r", "r", { list: () => Object.keys(files), read: (_, p) => (p in files ? { text: files[p], size: 1, hash: p, mtime: null } : null) }).items.filter((i) => i.kind === "endpoint").map((i) => i.title).sort();
  const beans = "@Controller('beans')\nexport class B { @Get() all() {} }";
  const starts = (prefix) => `const app = await NestFactory.create<NestExpressApplication>(A);${prefix ? ` app.setGlobalPrefix('${prefix}');` : ""}`;
  for (const other of ["NestFactory.createApplicationContext(Seed)", "NestFactory.createMicroservice(Jobs)", "NestFactory.create(Worker)"]) assert.deepEqual(scan({ "package.json": "{}", "src/main.ts": starts("api"), "src/seed.ts": other, "src/beans/b.ts": beans }), ["GET /api/beans"], other);
  assert.deepEqual(scan({ "package.json": "{}", "apps/api/src/main.ts": starts("api"), "apps/worker/src/main.ts": starts("jobs"), "apps/api/src/b.ts": beans, "apps/worker/src/b.ts": beans, "libs/x/b.ts": beans.replace("beans", "shared") }), ["GET /api/beans", "GET /jobs/beans", "GET /shared"]);
});

test("a guard that only counts calls asks nobody who they are, and a version that is no text is told as unknown", () => {
  const of = (code) => said(nestEndpoints(`@Controller('beans')\nexport class B { ${code} all() {} }`, nestSettings(MAIN)));
  assert.deepEqual(of("@UseGuards(ThrottlerGuard) @Get()"), ["GET /api/v1/beans"]);
  assert.deepEqual(of("@UseGuards(ThrottlerGuard, SignedIn) @Get()"), ["GET /api/v1/beans guarded"]);
  assert.deepEqual(of("@Version(NEWEST) @Get()"), ["GET /api/:unknown/beans"]);
  assert.deepEqual(of("@Version(VERSION_NEUTRAL) @Get()"), ["GET /api/beans"]);
  assert.equal(nestSettings("NestFactory.create(A); app.useGlobalGuards(new ThrottlerGuard());").guarded, false);
  assert.equal(nestSettings("NestFactory.create(A); app.useGlobalGuards(app.get(ThrottlerGuard));").guarded, false);
  assert.equal(nestSettings("NestFactory.create(A); app.useGlobalGuards(new SignedIn());").guarded, true);
});

test("a long comment in a .proto file is read at once", () => {
  const began = performance.now();
  assert.equal(endpointsOf("a.proto", `/*${"\n * text".repeat(16000)}\n*/\nservice Beans { rpc Roast(A) returns (B); }`)[0].path, "/Beans/Roast");
  assert.ok(performance.now() - began < 1000);
});
