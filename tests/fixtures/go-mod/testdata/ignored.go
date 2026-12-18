package testdata

import (
	"os"

	"github.com/gin-gonic/gin"
)

func ignoredRouter() *gin.Engine {
	_ = os.Getenv("TESTDATA_ONLY_SECRET")
	r := gin.Default()
	r.GET("/testdata-only", func(c *gin.Context) {})
	return r
}
