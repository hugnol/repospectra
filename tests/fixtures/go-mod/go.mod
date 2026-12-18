module example.com/inventory

go 1.22

require (
	github.com/gin-gonic/gin v1.10.0
	gorm.io/gorm v1.25.12
	gorm.io/driver/postgres v1.5.9
	github.com/jackc/pgx/v5 v5.6.0 // indirect
	example.com/inventory-core v0.1.0
)

replace example.com/inventory-core => ./internal/core
