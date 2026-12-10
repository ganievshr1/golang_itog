module example.com/finance-services/gateway

go 1.23.0

require (
	google.golang.org/grpc v1.71.1
	google.golang.org/protobuf v1.36.12
)

require github.com/golang-jwt/jwt/v5 v5.3.0 // indirect

require (
	example.com/finance-services/common v0.0.0
	golang.org/x/net v0.34.0 // indirect
	golang.org/x/sys v0.29.0 // indirect
	golang.org/x/text v0.21.0
	google.golang.org/genproto/googleapis/rpc v0.0.0-20250115164207-1a7da9e5054f // indirect
)

replace example.com/finance-services/common => ../common