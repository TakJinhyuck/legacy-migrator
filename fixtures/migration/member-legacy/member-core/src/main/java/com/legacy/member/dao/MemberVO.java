package com.legacy.member.dao;

import java.io.Serializable;

public class MemberVO implements Serializable {
    private Long memberNo;
    private String name;
    private String status;
    public Long getMemberNo() { return memberNo; }
    public void setMemberNo(Long memberNo) { this.memberNo = memberNo; }
    public String getName() { return name; }
    public void setName(String name) { this.name = name; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
}
