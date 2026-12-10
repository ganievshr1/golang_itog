package grpcserver

import (
	"context"
	"sort"

	"example.com/finance-services/ledger/internal/csvio"
	pb "example.com/finance-services/ledger/ledger/v1"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/emptypb"
)

func (s *Server) ImportCSV(
	ctx context.Context,
	in *pb.CsvFile,
) (*pb.ImportTransactionsResponse, error) {
	items, indexes, invalid, err := csvio.Decode(in.GetData())
	if err != nil {
		return nil, status.Error(codes.InvalidArgument, err.Error())
	}

	result, err := s.service.ImportTransactions(ctx, items, 4)
	if err != nil {
		return nil, rpcError(ctx, err)
	}

	out := &pb.ImportTransactionsResponse{
		Accepted: result.Accepted,
		Rejected: result.Rejected + int64(len(invalid)),
	}

	for _, e := range invalid {
		out.Errors = append(out.Errors, &pb.ImportError{
			Index: int32(e.Index),
			Error: e.Message,
		})
	}

	for _, e := range result.Errors {
		out.Errors = append(out.Errors, &pb.ImportError{
			Index: int32(indexes[e.Index]),
			Error: e.Error,
		})
	}

	sort.Slice(out.Errors, func(i, j int) bool {
		return out.Errors[i].Index < out.Errors[j].Index
	})

	return out, nil
}

func (s *Server) ExportCSV(
	ctx context.Context,
	_ *emptypb.Empty,
) (*pb.CsvFile, error) {
	items, err := s.service.ListTransactions(ctx)
	if err != nil {
		return nil, rpcError(ctx, err)
	}

	// Старые gRPC-клиенты без метаданных сохраняют технический формат.
	// HTTP Gateway явно передаёт excel или api.
	encode := csvio.Encode

	formats := metadata.ValueFromIncomingContext(ctx, "finance-csv-format")
	if len(formats) > 0 {
		switch formats[0] {
		case "excel":
			encode = csvio.EncodeExcel
		case "api":
			encode = csvio.Encode
		default:
			return nil, status.Error(codes.InvalidArgument, "unknown CSV format")
		}
	}

	data, err := encode(items)
	if err != nil {
		return nil, rpcError(ctx, err)
	}

	return &pb.CsvFile{Data: data}, nil
}
