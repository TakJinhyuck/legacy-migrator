package com.cloud.member.web;

import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import com.cloud.member.service.MemberService;

@Controller
public class MemberController {
    private final MemberService memberService;

    public MemberController(MemberService memberService) {
        this.memberService = memberService;
    }

    @GetMapping("/member/byNo.do")
    public String byNo(@RequestParam("memberNo") Long memberNo, Model model) {
        model.addAttribute("member", memberService.find(memberNo));
        return "member/detail";
    }

    @GetMapping("/member/list.do")
    public String list(@RequestParam("status") String status, Model model) {
        model.addAttribute("members", memberService.listActive(status));
        return "member/list";
    }
}
