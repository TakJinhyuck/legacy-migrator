package com.cloud.member.service;

import java.util.List;
import org.springframework.stereotype.Service;
import com.cloud.member.domain.Member;
import com.cloud.member.domain.MemberRepository;

@Service
public class MemberService {
    private final MemberRepository memberRepository;

    public MemberService(MemberRepository memberRepository) {
        this.memberRepository = memberRepository;
    }

    // manual: 개발자가 직접 수정 — 미조회 시 null 반환 유지
    public Member find(Long memberNo) {
        return memberRepository.findById(memberNo).orElse(null);
    }

    public List<Member> listActive(String status) {
        return memberRepository.findByStatusOrderByMemberNoAsc(status);
    }
}
