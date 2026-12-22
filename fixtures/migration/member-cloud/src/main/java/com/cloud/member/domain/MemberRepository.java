package com.cloud.member.domain;

import java.util.List;
import java.util.Optional;
import org.springframework.data.repository.Repository;

public interface MemberRepository extends Repository<Member, Long> {
    Optional<Member> findById(Long memberNo);
    List<Member> findByStatusOrderByMemberNoAsc(String status);
}
