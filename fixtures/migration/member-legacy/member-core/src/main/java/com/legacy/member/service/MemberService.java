package com.legacy.member.service;

import java.util.ArrayList;
import java.util.List;
import javax.annotation.Resource;
import org.springframework.stereotype.Service;
import com.legacy.member.dao.MemberMapper;
import com.legacy.member.dao.MemberVO;

@Service("memberService")
public class MemberService {

    @Resource(name = "memberMapper")
    private MemberMapper memberMapper;

    public MemberVO find(String name) {
        return memberMapper.findByName(name);
    }

    public MemberVO find(Long memberNo) {
        return memberMapper.findById(memberNo);
    }

    public MemberVO findInTenant(Long memberNo, String tenantId) {
        return memberMapper.findByIdAndTenant(memberNo, tenantId);
    }

    public List<MemberVO> listActive(String status) {
        return memberMapper.listByStatus(status);
    }

    public int approve(Long memberNo) {
        return memberMapper.updateStatus(memberNo);
    }

    public List<String> activeNames(List<MemberVO> members) {
        List<String> names = new ArrayList<String>();
        for (MemberVO m : members) {
            if (m.getStatus() != null) {
                names.add(m.getName());
            }
        }
        return names;
    }

    public List<String> namesWithAdmin(List<MemberVO> members) {
        List<String> result = activeNames(members);
        result.add("admin");
        return result;
    }

    public boolean sameGrade(String left, String right) {
        boolean same = left == null ? right == null : left.equals(right);
        return same;
    }
}
