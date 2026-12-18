package main

import (
	"os"

	"github.com/gin-gonic/gin"
)

func testRouter() *gin.Engine {
	_ = os.Getenv("TEST_ONLY_GO_SECRET")
	r := gin.Default()
	r.GET("/test-only", health)
	return r
}
