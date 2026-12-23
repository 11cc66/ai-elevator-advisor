package main

import (
	"bufio"
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/volcengine/ve-tos-golang-sdk/v2/tos"
	"github.com/volcengine/ve-tos-golang-sdk/v2/tos/enum"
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

func TestSafeHeaderMapPreservesSingleValueAndRejectsConflicts(t *testing.T) {
	headers := make(http.Header)
	headers["x-tos-version-id"] = []string{"GO-VERSION-A"}
	headers["X-TOS-VERSION-ID"] = []string{"GO-VERSION-A"}
	headers["X-Tos-Request-Id"] = []string{"request-a", "request-a"}
	normalized, err := safeHeaderMap(headers)
	if err != nil {
		t.Fatalf("expected equivalent headers to pass: %v", err)
	}
	if normalized["X-Tos-Version-Id"] != "GO-VERSION-A" {
		t.Fatalf("version header value was not preserved: %#v", normalized)
	}
	if normalized["X-Tos-Request-Id"] != "request-a" {
		t.Fatalf("request header value was not preserved: %#v", normalized)
	}

	conflicted := make(http.Header)
	conflicted["x-tos-version-id"] = []string{"GO-VERSION-A", "GO-VERSION-B"}
	if _, err := safeHeaderMap(conflicted); err == nil || err.Error() != "HEADER_CONFLICT" {
		t.Fatalf("expected HEADER_CONFLICT, got %v", err)
	}
}

func TestValidVersionIDRejectsMissingNullAndMalformedValues(t *testing.T) {
	for _, value := range []string{"", "null", "NULL", "-bad", "bad value", strings.Repeat("a", 256)} {
		if validVersionID(value) {
			t.Fatalf("expected invalid version id: %q", value)
		}
	}
	for _, value := range []string{"GO-VERSION-A", "v1.2_3~x", "0"} {
		if !validVersionID(value) {
			t.Fatalf("expected valid version id: %q", value)
		}
	}
}

func TestPendingAdmissionBoundsCountAndWireMemory(t *testing.T) {
	if err := pendingAdmissionError(maxPendingRequests, 0, 1); err == nil || err.Error() != "PENDING_REQUEST_LIMIT" {
		t.Fatalf("expected request limit, got %v", err)
	}
	if err := pendingAdmissionError(0, maxPendingWireBytes, 1); err == nil || err.Error() != "PENDING_MEMORY_LIMIT" {
		t.Fatalf("expected memory limit, got %v", err)
	}
	if err := pendingAdmissionError(maxPendingRequests-1, maxPendingWireBytes-1, 1); err != nil {
		t.Fatalf("expected admission, got %v", err)
	}
}

func TestBoundaryTransportRejectsProtectedHeaderConflict(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		response.Header()["x-tos-version-id"] = []string{"VERSION-A, VERSION-B"}
		response.Header().Set("x-tos-request-id", "request-a")
		response.WriteHeader(200)
	}))
	defer server.Close()
	transport, err := newBoundaryTransport(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	request, err := http.NewRequest(http.MethodHead, server.URL+"/bucket/key", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := transport.RoundTrip(request); !errors.Is(err, errHeaderConflict) {
		t.Fatalf("expected HEADER_CONFLICT, got %v", err)
	}
}

func TestBucketInfoResultMapsRecognizedTypeAndLocation(t *testing.T) {
	out := &tos.GetBucketInfoOutput{
		RequestInfo: tos.RequestInfo{StatusCode: 200},
		Bucket: tos.BucketInfo{
			Type:     enum.BucketTypeFNS,
			Location: "cn-beijing",
		},
	}
	result := bucketInfoResultFor(out)
	if result.StatusCode != 200 {
		t.Fatalf("expected status 200, got %d", result.StatusCode)
	}
	if result.Type == nil || *result.Type != "fns" {
		t.Fatalf("expected normalized fns type, got %#v", result.Type)
	}
	if result.Location == nil || *result.Location != "cn-beijing" {
		t.Fatalf("expected location to be preserved, got %#v", result.Location)
	}

	unknown := &tos.GetBucketInfoOutput{
		RequestInfo: tos.RequestInfo{StatusCode: 200},
		Bucket: tos.BucketInfo{
			Type: "unexpected",
		},
	}
	unknownResult := bucketInfoResultFor(unknown)
	if unknownResult.Type != nil || unknownResult.Location != nil {
		t.Fatalf("expected unrecognized bucket info to stay null, got %#v", unknownResult)
	}
}

func TestBucketAclResultPreservesGrantsAndPrivateState(t *testing.T) {
	private := bucketAclResultFor(&tos.GetBucketACLOutput{
		RequestInfo: tos.RequestInfo{StatusCode: 200},
		Grants: []tos.GrantV2{
			{
				GranteeV2:  tos.GranteeV2{Type: enum.GranteeUser},
				Permission: enum.PermissionFullControl,
			},
		},
	})
	if !private.IsPrivate || len(private.Grants) != 1 {
		t.Fatalf("expected private canonical grant, got %#v", private)
	}
	if private.Grants[0].GranteeType != "CanonicalUser" ||
		private.Grants[0].Canned != nil ||
		private.Grants[0].Permission != "FULL_CONTROL" {
		t.Fatalf("unexpected canonical grant mapping: %#v", private.Grants[0])
	}

	mixed := bucketAclResultFor(&tos.GetBucketACLOutput{
		RequestInfo: tos.RequestInfo{StatusCode: 200},
		Grants: []tos.GrantV2{
			{
				GranteeV2: tos.GranteeV2{
					Type:   enum.GranteeGroup,
					Canned: enum.CannedAllUsers,
				},
				Permission: enum.PermissionRead,
			},
			{
				GranteeV2: tos.GranteeV2{
					Type:   "unexpected",
					Canned: "unexpected",
				},
				Permission: "CUSTOM",
			},
		},
	})
	if mixed.IsPrivate {
		t.Fatal("expected public group grant to make ACL non-private")
	}
	if len(mixed.Grants) != 2 {
		t.Fatalf("expected both grants to be preserved, got %#v", mixed.Grants)
	}
	if mixed.Grants[0].GranteeType != "Group" ||
		mixed.Grants[0].Canned == nil ||
		*mixed.Grants[0].Canned != "AllUsers" ||
		mixed.Grants[0].Permission != "READ" {
		t.Fatalf("unexpected public group mapping: %#v", mixed.Grants[0])
	}
	if mixed.Grants[1].GranteeType != "Unknown" ||
		mixed.Grants[1].Canned != nil ||
		mixed.Grants[1].Permission != "CUSTOM" {
		t.Fatalf("expected unknown grantee to remain unknown, got %#v", mixed.Grants[1])
	}
}
