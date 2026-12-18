package com.example.billing.web;

import org.springframework.web.bind.annotation.*;
import java.util.List;

@RestController
@RequestMapping("/api/orders")
public class OrderController {
    private static final String BASE = "/reports";

    @GetMapping
    public List<String> list() {
        return List.of();
    }

    @GetMapping("/{id}")
    public String get(@PathVariable String id) {
        return id;
    }

    @PostMapping
    public String create(@RequestBody String body) {
        return body;
    }

    @RequestMapping(value = "/legacy", method = {RequestMethod.GET, RequestMethod.POST})
    public String legacy() {
        return "legacy";
    }

    @GetMapping(BASE + "/daily")
    public String daily() {
        return "daily";
    }

    @GetMapping(dynamicPath())
    public String dynamic() {
        return "dynamic";
    }

    private String dynamicPath() {
        return "/runtime";
    }
}
