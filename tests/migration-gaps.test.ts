import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanProject } from "../src/lib/scanner";
import { generateReport } from "../src/lib/analyzer/generate";
import { saveReport } from "../src/lib/analyzer/reportStore";

const xml = (s: string) => '<mapper namespace="demo.MemberMapper">'+s+'</mapper>';
const find = '<select id="find">SELECT ID FROM MEMBER</select>';
async function fixture(run: (dir:string)=>Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(),"legacy-gap-"));
  try { await run(dir); } finally { await rm(dir,{recursive:true,force:true}); }
}
test("G01 keep unique SQL in a partially duplicated mapper",()=>fixture(async root=>{
  await writeFile(join(root,"A.xml"),xml(find));
  await writeFile(join(root,"B.xml"),xml(find+'<select id="findHistory">SELECT ID FROM HISTORY</select>'));
  const scan=await scanProject(root);
  assert.ok(scan.statements.some(s=>s.id==="findHistory"),"findHistory disappeared");
}));
test("G02 keep both databaseId variants in raw inventory",()=>fixture(async root=>{
  for (const db of ["oracle","mysql"]) await writeFile(join(root,db+".xml"),xml(find.replace("id=", 'databaseId="'+db+'" id=')));
  const scan=await scanProject(root);
  assert.equal(scan.statements.filter(s=>s.id==="find").length,2);
}));
test("G03 overloads keep their own mapper calls",()=>fixture(async root=>{
  await writeFile(join(root,"MemberController.java"),`package demo;
@Controller
public class MemberController {
 private MemberMapper mapper;
 @RequestMapping("/one")
 public String find(String name) { return mapper.byName(name); }
 @RequestMapping("/two")
 public String find(Long id) { return mapper.byId(id); }
}`);
  await writeFile(join(root,"MemberMapper.java"),`package demo;
public interface MemberMapper {
 String byName(String name);
 String byId(Long id);
}`);
  await writeFile(join(root,"MemberMapper.xml"),xml('<select id="byName">SELECT NAME FROM MEMBER</select><select id="byId">SELECT ID FROM MEMBER</select>'));
  const scan=await scanProject(root);
  assert.deepEqual(scan.apis.map(a=>a.statements.join(",")).sort(),["demo.MemberMapper.byId","demo.MemberMapper.byName"]);
}));
test("G04 never display an unscoped report in another project",()=>fixture(async root=>{
  const dataDir=join(root,"reports");
  const scans=[];
  for (const project of ["A","B"]) {
    const dir=join(root,project);
    await mkdir(dir);
    await writeFile(join(dir,"M.xml"),xml(find.replace("FROM MEMBER","FROM MEMBER_"+project)));
    scans.push(await scanProject(dir));
  }
  await saveReport(scans[0].sqlUnits[0].id,"FROM_PROJECT_A",dataDir);
  const settings={llmProvider:"none"} as Parameters<typeof generateReport>[0]["settings"];
  const outcome=await generateReport({scan:scans[1],unitId:scans[1].sqlUnits[0].id,settings,dataDir}).catch((e:unknown)=>{
    if(e instanceof Error && e.message.includes("AI 가 연결되어 있지")) return null;
    throw e;
  });
  assert.notEqual(outcome?.kind==="cached" ? outcome.report.markdown : null,"FROM_PROJECT_A");
}));
