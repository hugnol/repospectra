package com.example.inventory

import jakarta.persistence.Entity
import jakarta.persistence.Id
import jakarta.persistence.Table

@Entity
@Table(name = "items")
class ItemEntity {
    @Id
    var id: Long = 0
}
