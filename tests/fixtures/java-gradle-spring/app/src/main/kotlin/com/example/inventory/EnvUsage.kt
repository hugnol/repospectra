package com.example.inventory

import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.context.properties.ConfigurationProperties
import org.springframework.stereotype.Component

@Component
class EnvUsage {
    @Value("\${app.inventory.flag}")
    private lateinit var flag: String

    fun mode(): String? = System.getenv("INVENTORY_MODE")

    fun secret(): String? = System.getenv("INVENTORY_API_SECRET")
}

@ConfigurationProperties(prefix = "app.inventory")
class InventorySettings
