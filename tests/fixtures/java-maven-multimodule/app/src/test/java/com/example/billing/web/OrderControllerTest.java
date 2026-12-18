package com.example.billing.web;

import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

@SpringBootApplication
@RestController
public class OrderControllerTest {
    @GetMapping("/test-only")
    public String testOnly() {
        return "test";
    }
}
