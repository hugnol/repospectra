package com.example.inventory

import org.springframework.web.bind.annotation.*

@RestController
@RequestMapping("/api/items")
class ItemController {
    @GetMapping
    fun list(): List<String> = emptyList()

    @GetMapping("/{id}")
    fun get(@PathVariable id: String): String = id

    @PostMapping
    fun create(@RequestBody body: String): String = body
}
