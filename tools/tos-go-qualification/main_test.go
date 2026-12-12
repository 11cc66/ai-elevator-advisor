package main

import (
	"bufio"
	"bytes"
	"errors"
	"io"
	"strings"
	"testing"
)

func TestReadBoundedLineRejectsOversizeFrame(t *testing.T) {
	reader := bufio.NewReader(strings.NewReader(
		strings.Repeat("x", 32) + "\n",
	))
	_, err := readBoundedLine(reader, 16)
	if err == nil || err.Error() != "FRAME_TOO_LARGE" {
		t.Fatalf("expected FRAME_TOO_LARGE, got %v", err)
	}
}

func TestValidateOfflineTargetRejectsNonLoopbackHTTP(t *testing.T) {
	profile := roleProfile{
		AccessKeyID:     "ak",
		AccessKeySecret: "sk",
		AccountID:       "account",
		Region:          "cn-beijing",
		Bucket:          "bucket",
		Prefix:          "tos-sandbox-r1/run/",
		Endpoint:        "http://example.com",
	}
	request := protocolRequest{
		ProtocolVersion: protocolVersion,
		RequestID:       "request-1",
		Role:            "web",
		Target: protocolTarget{
			ProviderKind: "VOLCENGINE_TOS",
			Role:         "web",
			Environment:  "OFFLINE_REPLICA",
			AccountID:    "account",
			Region:       "cn-beijing",
			Bucket:       "bucket",
			Prefix:       "tos-sandbox-r1/run/",
		},
		Endpoint: "http://example.com",
	}
	err := validateTarget(request, profile)
	if err == nil || err.Error() != "OFFLINE_ENDPOINT_NOT_LOOPBACK" {
		t.Fatalf("expected offline endpoint rejection, got %v", err)
	}
}

func TestPatternReaderReportsEarlyDisconnect(t *testing.T) {
	reader := &patternReader{
		remaining: 1024,
		failAfter: 10,
		failErr:   io.ErrUnexpectedEOF,
	}
	_, err := io.ReadAll(reader)
	if !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("expected unexpected EOF, got %v", err)
	}
}

func TestDecodeStrictRejectsTrailingData(t *testing.T) {
	input := bytes.NewBufferString(`{"value":"one"}{"value":"two"}`)
	target := struct {
		Value string `json:"value"`
	}{}
	if err := decodeStrict(input.Bytes(), &target); err == nil {
		t.Fatal("expected trailing data rejection")
	}
}
