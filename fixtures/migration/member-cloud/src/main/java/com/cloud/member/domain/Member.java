package com.cloud.member.domain;

import jakarta.persistence.*;

@Entity
@Table(name = "MEMBER")
public class Member {
    @Id
    @Column(name = "MEMBER_NO", nullable = false)
    private Long memberNo;

    @Column(name = "NAME", length = 50)
    private String name;

    @Column(name = "STATUS", nullable = false, length = 10)
    private String status;

    protected Member() {}

    public Long getMemberNo() { return memberNo; }
    public String getName() { return name; }
    public String getStatus() { return status; }
}
