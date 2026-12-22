package com.cloud.member.web;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class HealthController {
    @GetMapping("/internal/ping")
    public String ping() {
        return "ok";
    }
}
