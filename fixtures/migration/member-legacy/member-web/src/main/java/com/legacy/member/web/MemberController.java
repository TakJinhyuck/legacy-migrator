package com.legacy.member.web;

import javax.annotation.Resource;
import javax.servlet.http.HttpServletRequest;
import org.springframework.stereotype.Controller;
import org.springframework.ui.Model;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import com.legacy.common.util.StringUtil;
import com.legacy.member.service.MemberService;

@Controller
@RequestMapping("/member")
public class MemberController {

    @Resource(name = "memberService")
    private MemberService memberService;

    @RequestMapping("/detail.do")
    public String detail(@RequestParam("name") String name, Model model) {
        if (StringUtil.isEmpty(name)) {
            return "member/notFound";
        }
        model.addAttribute("member", memberService.find(name));
        return "member/detail";
    }

    @RequestMapping("/byNo.do")
    public String byNo(@RequestParam("memberNo") Long memberNo, Model model) {
        model.addAttribute("member", memberService.find(memberNo));
        return "member/detail";
    }

    @RequestMapping("/tenant.do")
    public String tenant(@RequestParam("memberNo") Long memberNo, HttpServletRequest request, Model model) {
        String tenantId = (String) request.getSession().getAttribute("TENANT_ID");
        model.addAttribute("member", memberService.findInTenant(memberNo, tenantId));
        return "member/detail";
    }

    @RequestMapping("/list.do")
    public String list(@RequestParam("status") String status, Model model) {
        model.addAttribute("members", memberService.listActive(status));
        return "member/list";
    }

    @RequestMapping("/approve.do")
    public String approve(@RequestParam("memberNo") Long memberNo) {
        memberService.approve(memberNo);
        return "redirect:/member/byNo.do?memberNo=" + memberNo;
    }
}
