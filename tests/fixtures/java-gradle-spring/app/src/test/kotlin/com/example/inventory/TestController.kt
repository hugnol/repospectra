package com.example.inventory

import org.springframework.boot.autoconfigure.SpringBootApplication
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RestController

@SpringBootApplication
@RestController
class TestController {
    @GetMapping("/test-only")
    fun testOnly(): String = "test"
}
