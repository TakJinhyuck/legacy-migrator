package com.legacy.member.dao;

import java.util.List;
import org.apache.ibatis.annotations.Param;

public interface MemberMapper {
    MemberVO findById(Long memberNo);
    MemberVO findByName(String name);
    MemberVO findByIdAndTenant(@Param("memberNo") Long memberNo, @Param("tenantId") String tenantId);
    List<MemberVO> listByStatus(String status);
    int updateStatus(Long memberNo);
    int countUnused();
    int purgeDeleted(@Param("tenantId") String tenantId);
}
