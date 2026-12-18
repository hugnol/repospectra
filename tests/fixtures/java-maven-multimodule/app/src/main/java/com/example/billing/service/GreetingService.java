package com.example.billing.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Service;

@Service
public class GreetingService {
    @Value("${app.greeting}")
    private String greeting;

    @Value("${app.api-key}")
    private String apiKey;

    public String featureFlag() {
        return System.getenv("BILLING_FEATURE_FLAG");
    }

    public String databasePassword() {
        return System.getenv("BILLING_DB_PASSWORD");
    }
}

@ConfigurationProperties(prefix = "app.inventory")
class InventoryProperties {
    private int size;
}
