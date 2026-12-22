/**
 * Phase 7 테스트 계획 생성기 (문서 5절) — 후보·출처·경계값·미확정 BLOCKED·위험 등급 미분류
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { scanProject } from '../src/lib/scanner';
import { candidateToCase, planFromScan } from '../src/lib/verification/planner';
import { executeCase } from '../src/lib/verification/runner';
import { importPostman, validateCases } from '../src/lib/verification/schema';

function project(): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'p7plan-'));
  const j = path.join(root, 'src/main/java/com/fake/pay');
  const r = path.join(root, 'src/main/resources/mapper');
  mkdirSync(j, { recursive: true });
  mkdirSync(r, { recursive: true });
  writeFileSync(path.join(j, 'PayController.java'), `package com.fake.pay;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import javax.annotation.Resource;
@Controller
public class PayController {
    @Resource(name = "payService")
    private PayService payService;

    @RequestMapping("/pay/fee.do")
    public String fee(@RequestParam("amount") Long amount) {
        return payService.fee(amount);
    }
}
`);
  writeFileSync(path.join(j, 'PayService.java'), `package com.fake.pay;
import org.springframework.stereotype.Service;
import javax.annotation.Resource;
@Service("payService")
public class PayService {
    @Resource(name = "payMapper")
    private PayMapper payMapper;

    public String fee(Long amount) {
        if (amount >= 10000) {
            return payMapper.selectPremium(amount);
        }
        return payMapper.selectBasic(amount);
    }
}
`);
  writeFileSync(path.join(j, 'PayMapper.java'), `package com.fake.pay;
public interface PayMapper {
    String selectPremium(Long amount);
    String selectBasic(Long amount);
}
`);
  writeFileSync(path.join(r, 'PayMapper.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE mapper PUBLIC "-//mybatis.org//DTD Mapper 3.0//EN" "http://mybatis.org/dtd/mybatis-3-mapper.dtd">
<mapper namespace="com.fake.pay.PayMapper">
  <select id="selectPremium" resultType="string">SELECT FEE FROM TB_FEE WHERE GRADE = 'P' AND #{amount} > 0</select>
  <select id="selectBasic" resultType="string">SELECT FEE FROM TB_FEE WHERE GRADE = 'B' AND #{amount} > 0</select>
</mapper>
`);
  return root;
}

describe('Phase 7 테스트 계획 생성기', () => {
  it('금액 10,000 조건 → 9,999/10,000/10,001 경계 후보, 출처 파일·행 포함, 기대값은 추정', async () => {
    const scan = await scanProject(project());
    const plan = planFromScan(scan);
    const b = plan.candidates.filter((c) => c.kind === 'boundary');
    assert.deepEqual(b.map((c) => c.input.amount), [9999, 10000, 10001], JSON.stringify(plan.candidates.map((c) => [c.kind, c.input])));
    assert.ok(b.every((c) => c.evidence.some((e) => e.file.endsWith("PayService.java") && e.line === 10)), JSON.stringify(b[0].evidence));
    assert.ok(plan.candidates.every((c) => c.expectedSource === 'estimated'));
    assert.equal(b[0].suggestedRisk, 'read_only');
    assert.ok(plan.candidates.some((c) => c.kind === 'missing' && c.title.includes('amount')), JSON.stringify(plan.candidates.map((c) => [c.unitId, c.kind, c.title])));
    const normal = plan.candidates.find((c) => c.kind === 'normal')!;
    assert.equal(normal.state, 'BLOCKED', '입력값 미확정은 BLOCKED');
  });

  it('검토 전 후보는 위험 등급 미분류 → 실행 시 BLOCKED, 추정 기대값은 PASS 불가', async () => {
    const scan = await scanProject(project());
    const c = planFromScan(scan).candidates.find((x) => x.kind === 'boundary')!;
    const unreviewed = candidateToCase(c);
    assert.equal(unreviewed.risk, undefined);
    const r = await executeCase({ ...unreviewed, baseline: { status: 200, body: {} }, candidate: { status: 200, body: {} } }, { targets: [] });
    assert.equal(r.status, 'BLOCKED');
    const reviewed = candidateToCase(c, { risk: 'read_only' });
    const r2 = await executeCase({ ...reviewed, baseline: { status: 200, body: {} }, candidate: { status: 200, body: {} } }, { targets: [] });
    assert.equal(r2.status, 'BLOCKED', '기대값이 자동 추정뿐이면 검증 완료 아님');
  });

  it('입력 검증: 스크립트·명령 필드와 절대 주소 거절, Postman 스크립트는 실행하지 않고 수동 설정 필요', () => {
    assert.throws(() => validateCases([{ caseId: 'a', script: 'rm -rf /' }]), /스크립트/);
    assert.throws(() => validateCases([{ caseId: 'a', target: { targetId: 't', request: { method: 'GET', path: 'http://prod.example/api' } } }]), /절대 주소/);
    assert.throws(() => validateCases([{ caseId: 'a', baseline: { text: '<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>' } }]), /외부 엔티티/);
    assert.throws(() => validateCases([{ caseId: 'a' }, { caseId: 'a' }]), /중복/);
    const imported = importPostman(
      {
        item: [
          { name: 'member', request: { method: 'GET', url: { raw: 'https://prod.example.com/member/byNo.do?memberNo=1', path: ['member', 'byNo.do'] } } },
          { name: 'login', event: [{ listen: 'prerequest', script: { exec: ['pm.environment.set("t", 1)'] } }], request: { method: 'POST', url: '{{host}}/login' } },
        ],
      },
      'dev-target',
    );
    assert.equal(imported.length, 2);
    assert.equal(imported[0].case.target!.request.path, '/member/byNo.do');
    assert.equal(imported[0].case.risk, undefined, '가져온 요청은 미분류(blocked)');
    assert.equal(imported[0].manualSetup, null);
    assert.match(imported[1].manualSetup!, /스크립트/);
  });
});
