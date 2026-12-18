package com.example.billing.web;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseBody;

@Controller
@RequestMapping("/api/health")
public class HealthController {
    @GetMapping
    @ResponseBody
    public String health() {
        return "ok";
    }
}
