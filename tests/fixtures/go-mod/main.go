package main

import (
	"os"

	"github.com/gin-gonic/gin"
)

const dynamicPath = "/api/reports"

func main() {
	r := gin.Default()
	r.GET("/health", health)
	api := r.Group("/api")
	api.GET("/items", listItems)
	api.POST("/items", createItem)
	api.GET(dynamicPath, reports)
	v2 := api.Group("/v2")
	v2.GET("/ping", ping)

	port := os.Getenv("PORT")
	databaseURL := os.Getenv("DATABASE_URL")
	apiToken, _ := os.LookupEnv("API_TOKEN")
	mode := os.Getenv("APP_MODE")
	_, _, _, _ = port, databaseURL, apiToken, mode
}

func health(c *gin.Context)    {}
func listItems(c *gin.Context) {}
func createItem(c *gin.Context) {}
func reports(c *gin.Context)   {}
func ping(c *gin.Context)      {}
