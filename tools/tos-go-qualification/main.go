package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/volcengine/ve-tos-golang-sdk/v2/tos"
	"github.com/volcengine/ve-tos-golang-sdk/v2/tos/enum"
)

const (
	protocolVersion           = 1
	maxObjectBytes      int64 = 20 * 1024 * 1024
	maxFrameBytes             = 29 * 1024 * 1024
	maxErrorBodyBytes   int64 = 1024 * 1024
	maxConcurrent             = 8
	maxPendingRequests        = 16
	maxPendingWireBytes int64 = 64 * 1024 * 1024
	maxListPages              = 100
)

var (
	errUploadTooLarge   = errors.New("UPLOAD_TOO_LARGE")
	errDownloadTooLarge = errors.New("DOWNLOAD_TOO_LARGE")
	errRedirectBlocked  = errors.New("REDIRECT_BLOCKED")
	errResponseTooLarge = errors.New("RESPONSE_TOO_LARGE")
	errHeaderConflict   = errors.New("HEADER_CONFLICT")
)

type protocolTarget struct {
	ProviderKind string `json:"providerKind"`
	Role         string `json:"role"`
	Environment  string `json:"environment"`
	AccountID    string `json:"accountId"`
	Region       string `json:"region"`
	Bucket       string `json:"bucket"`
	Prefix       string `json:"prefix"`
}

type protocolRequest struct {
	ProtocolVersion int             `json:"protocolVersion"`
	RequestID       string          `json:"requestId"`
	Operation       string          `json:"operation"`
	Role            string          `json:"role"`
	Target          protocolTarget  `json:"target"`
	Endpoint        string          `json:"endpoint"`
	Input           json.RawMessage `json:"input"`
	TimeoutMs       int             `json:"timeoutMs"`
}

type protocolError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type protocolResponse struct {
	ProtocolVersion int             `json:"protocolVersion"`
	RequestID       string          `json:"requestId"`
	OK              bool            `json:"ok"`
	Result          json.RawMessage `json:"result,omitempty"`
	Error           *protocolError  `json:"error,omitempty"`
}

type putResult struct {
	StatusCode int               `json:"statusCode"`
	Headers    map[string]string `json:"headers"`
	ErrorCode  string            `json:"errorCode,omitempty"`
	VersionID  string            `json:"versionId,omitempty"`
	RequestID  string            `json:"requestId,omitempty"`
}

type bucketInfoResult struct {
	StatusCode int     `json:"statusCode"`
	Type       *string `json:"type"`
	Location   *string `json:"location"`
	ErrorCode  string  `json:"errorCode,omitempty"`
}

type aclGrantResult struct {
	GranteeType string  `json:"granteeType"`
	Canned      *string `json:"canned"`
	Permission  string  `json:"permission"`
}

type bucketAclResult struct {
	StatusCode int              `json:"statusCode"`
	IsPrivate  bool             `json:"isPrivate"`
	Grants     []aclGrantResult `json:"grants"`
	ErrorCode  string           `json:"errorCode,omitempty"`
}

type bucketPolicyResult struct {
	StatusCode int     `json:"statusCode"`
	Policy     *string `json:"policy"`
	ErrorCode  string  `json:"errorCode,omitempty"`
}

type responseLossResult struct {
	RequestDispatched    bool    `json:"requestDispatched"`
	Outcome              string  `json:"outcome"`
	OperationIdentity    string  `json:"operationIdentity"`
	AttemptIdentity      string  `json:"attemptIdentity"`
	ObjectKey            string  `json:"objectKey"`
	VersionCreated       bool    `json:"versionCreated"`
	WriteVersionID       *string `json:"writeVersionId"`
	WriteRequestID       *string `json:"writeRequestId"`
	ResponseDropExecuted bool    `json:"responseDropExecuted"`
	ClientResult         string  `json:"clientResult"`
	StatusCode           int     `json:"statusCode,omitempty"`
	ErrorCode            string  `json:"errorCode,omitempty"`
}

type getResult struct {
	StatusCode int               `json:"statusCode"`
	Headers    map[string]string `json:"headers"`
	BodyBase64 string            `json:"bodyBase64"`
	SizeBytes  int64             `json:"sizeBytes"`
	SHA256     string            `json:"sha256"`
	RequestID  string            `json:"requestId"`
	ErrorCode  string            `json:"errorCode,omitempty"`
}

type listedVersion struct {
	Key            string `json:"key"`
	VersionID      string `json:"versionId"`
	IsDeleteMarker bool   `json:"isDeleteMarker"`
}

type listResult struct {
	StatusCode int             `json:"statusCode"`
	IsComplete bool            `json:"isComplete"`
	Versions   []listedVersion `json:"versions"`
	ErrorCode  string          `json:"errorCode,omitempty"`
}

type associationResult struct {
	EvidenceSource          string  `json:"evidenceSource"`
	OperationIdentity       *string `json:"operationIdentity"`
	ObjectKey               *string `json:"objectKey"`
	WriteRequestID          *string `json:"writeRequestId"`
	WriteVersionID          *string `json:"writeVersionId"`
	ExactReadRequestID      *string `json:"exactReadRequestId"`
	ExactReadVersionID      *string `json:"exactReadVersionId"`
	ExactReadSizeBytes      *string `json:"exactReadSizeBytes"`
	ExactReadChecksumSha256 *string `json:"exactReadChecksumSha256"`
}

type roleProfile struct {
	AccessKeyID     string
	AccessKeySecret string
	AccountID       string
	Region          string
	Bucket          string
	Prefix          string
	Endpoint        string
}

type patternReader struct {
	remaining int64
	offset    int64
	failAfter int64
	failErr   error
}

func (r *patternReader) Read(p []byte) (int, error) {
	if r.failAfter >= 0 && r.offset >= r.failAfter {
		return 0, r.failErr
	}
	if r.remaining == 0 {
		return 0, io.EOF
	}
	n := int64(len(p))
	if n > r.remaining {
		n = r.remaining
	}
	if r.failAfter >= 0 && r.offset+n > r.failAfter {
		n = r.failAfter - r.offset
	}
	if n == 0 {
		return 0, r.failErr
	}
	for i := int64(0); i < n; i++ {
		p[i] = byte((r.offset + i) % 251)
	}
	r.offset += n
	r.remaining -= n
	if r.failAfter >= 0 && r.offset >= r.failAfter {
		return int(n), r.failErr
	}
	return int(n), nil
}

type boundaryTransport struct {
	base          *http.Transport
	allowedOrigin string
	maxBytes      int64
}

func newBoundaryTransport(endpoint string) (*boundaryTransport, error) {
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Hostname() == "" {
		return nil, errors.New("INVALID_ENDPOINT")
	}
	base := http.DefaultTransport.(*http.Transport).Clone()
	base.Proxy = nil
	base.DisableCompression = true
	base.ForceAttemptHTTP2 = false
	return &boundaryTransport{
		base:          base,
		allowedOrigin: parsed.Scheme + "://" + parsed.Host,
		maxBytes:      maxObjectBytes,
	}, nil
}

func (t *boundaryTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.URL.Scheme+"://"+req.URL.Host != t.allowedOrigin {
		return nil, errors.New("ENDPOINT_ESCAPE_BLOCKED")
	}
	if req.Body != nil {
		if req.ContentLength > t.maxBytes {
			_ = req.Body.Close()
			return nil, errUploadTooLarge
		}
		data, err := readAtMost(req.Body, t.maxBytes)
		_ = req.Body.Close()
		if err != nil {
			return nil, err
		}
		req.Body = io.NopCloser(bytes.NewReader(data))
		req.ContentLength = int64(len(data))
		req.GetBody = func() (io.ReadCloser, error) {
			return io.NopCloser(bytes.NewReader(data)), nil
		}
	}
	resp, err := t.base.RoundTrip(req)
	if err != nil {
		return nil, err
	}
	if _, err := safeHeaderMap(resp.Header); err != nil {
		_ = resp.Body.Close()
		return nil, err
	}
	if resp.StatusCode >= 300 && resp.StatusCode < 400 {
		_ = resp.Body.Close()
		return nil, errRedirectBlocked
	}
	responseLimit := maxErrorBodyBytes
	limitError := errResponseTooLarge
	if req.Method == http.MethodGet {
		responseLimit = t.maxBytes
		limitError = errDownloadTooLarge
	}
	if resp.ContentLength > responseLimit {
		_ = resp.Body.Close()
		return nil, limitError
	}
	data, err := readAtMost(resp.Body, responseLimit)
	_ = resp.Body.Close()
	if err != nil {
		if errors.Is(err, errUploadTooLarge) {
			return nil, limitError
		}
		return nil, err
	}
	resp.Body = io.NopCloser(bytes.NewReader(data))
	resp.ContentLength = int64(len(data))
	resp.Header.Set("Content-Length", strconv.Itoa(len(data)))
	return resp, nil
}

func readAtMost(reader io.Reader, limit int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil {
		return data, err
	}
	if int64(len(data)) > limit {
		return data, errUploadTooLarge
	}
	return data, nil
}

func readBoundedLine(reader *bufio.Reader, limit int) ([]byte, error) {
	line := make([]byte, 0, 4096)
	for {
		part, err := reader.ReadSlice('\n')
		if len(line)+len(part) > limit {
			return nil, errors.New("FRAME_TOO_LARGE")
		}
		line = append(line, part...)
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		if err != nil {
			return nil, err
		}
		return bytes.TrimSuffix(line, []byte{'\n'}), nil
	}
}

func decodeStrict(data []byte, target any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return err
	}
	var trailing any
	if err := decoder.Decode(&trailing); !errors.Is(err, io.EOF) {
		return errors.New("TRAILING_PROTOCOL_DATA")
	}
	return nil
}

func roleProfileFor(role string) (roleProfile, error) {
	switch role {
	case "qualification", "web", "worker":
	default:
		return roleProfile{}, errors.New("ROLE_INVALID")
	}
	profile := roleProfile{
		AccessKeyID:     os.Getenv("TOS_" + strings.ToUpper(role) + "_ACCESS_KEY_ID"),
		AccessKeySecret: os.Getenv("TOS_" + strings.ToUpper(role) + "_ACCESS_KEY_SECRET"),
		AccountID:       os.Getenv("TOS_" + strings.ToUpper(role) + "_ACCOUNT_ID"),
		Region:          os.Getenv("TOS_" + strings.ToUpper(role) + "_REGION"),
		Bucket:          os.Getenv("TOS_" + strings.ToUpper(role) + "_BUCKET"),
		Prefix:          os.Getenv("TOS_" + strings.ToUpper(role) + "_PREFIX"),
		Endpoint:        os.Getenv("TOS_" + strings.ToUpper(role) + "_ENDPOINT"),
	}
	if profile.AccessKeyID == "" || profile.AccessKeySecret == "" ||
		profile.AccountID == "" || profile.Region == "" ||
		profile.Bucket == "" || profile.Prefix == "" ||
		profile.Endpoint == "" {
		return roleProfile{}, errors.New("ROLE_IDENTITY_UNAVAILABLE")
	}
	return profile, nil
}

func validObjectKey(prefix, objectKey string) bool {
	return objectKey != "" &&
		len(objectKey) <= 1024 &&
		strings.HasPrefix(objectKey, prefix) &&
		!strings.Contains(objectKey, "..")
}

func validVersionID(versionID string) bool {
	if len(versionID) == 0 ||
		len(versionID) > 255 ||
		strings.EqualFold(versionID, "null") {
		return false
	}
	for index, char := range versionID {
		if index == 0 {
			if !((char >= 'A' && char <= 'Z') ||
				(char >= 'a' && char <= 'z') ||
				(char >= '0' && char <= '9')) {
				return false
			}
			continue
		}
		if !((char >= 'A' && char <= 'Z') ||
			(char >= 'a' && char <= 'z') ||
			(char >= '0' && char <= '9') ||
			char == '.' ||
			char == '_' ||
			char == '~' ||
			char == '-') {
			return false
		}
	}
	return true
}

func offlineTargetDigest(target protocolTarget) string {
	encoded, _ := json.Marshal(struct {
		ProviderKind string `json:"providerKind"`
		AccountID    string `json:"accountId"`
		Region       string `json:"region"`
		Bucket       string `json:"bucket"`
		Prefix       string `json:"prefix"`
	}{
		ProviderKind: target.ProviderKind,
		AccountID:    target.AccountID,
		Region:       target.Region,
		Bucket:       target.Bucket,
		Prefix:       target.Prefix,
	})
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])[:16]
}

func stringMapValue(values map[string]any, key string) string {
	value, ok := values[key]
	if !ok {
		return ""
	}
	stringValue, ok := value.(string)
	if !ok {
		return ""
	}
	return stringValue
}

func pendingAdmissionError(active int, pendingBytes, frameBytes int64) error {
	if active >= maxPendingRequests {
		return errors.New("PENDING_REQUEST_LIMIT")
	}
	if frameBytes < 0 ||
		pendingBytes < 0 ||
		pendingBytes+frameBytes > maxPendingWireBytes {
		return errors.New("PENDING_MEMORY_LIMIT")
	}
	return nil
}

func validateTarget(req protocolRequest, profile roleProfile) error {
	if req.ProtocolVersion != protocolVersion {
		return errors.New("PROTOCOL_VERSION_MISMATCH")
	}
	if req.RequestID == "" {
		return errors.New("REQUEST_ID_MISSING")
	}
	if req.Role != req.Target.Role {
		return errors.New("ROLE_TARGET_MISMATCH")
	}
	if req.Target.ProviderKind != "VOLCENGINE_TOS" {
		return errors.New("PROVIDER_MISMATCH")
	}
	if req.Target.AccountID != profile.AccountID ||
		req.Target.Region != profile.Region ||
		req.Target.Bucket != profile.Bucket ||
		req.Target.Prefix != profile.Prefix ||
		req.Endpoint != profile.Endpoint {
		return errors.New("TARGET_BINDING_MISMATCH")
	}
	if req.Target.Environment != "OFFLINE_REPLICA" {
		return errors.New("OFFLINE_MODE_REQUIRED")
	}
	if !strings.HasPrefix(req.Target.Prefix, "tos-sandbox-r1/") ||
		strings.Contains(req.Target.Prefix, "..") {
		return errors.New("PREFIX_NOT_AUTHORIZED")
	}
	parsed, err := url.Parse(req.Endpoint)
	if err != nil || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return errors.New("ENDPOINT_INVALID")
	}
	ip := net.ParseIP(parsed.Hostname())
	if parsed.Scheme != "http" ||
		ip == nil ||
		!ip.IsLoopback() ||
		parsed.Port() == "" {
		return errors.New("OFFLINE_ENDPOINT_NOT_LOOPBACK")
	}
	return nil
}

func newClient(req protocolRequest, profile roleProfile) (*tos.ClientV2, error) {
	transport, err := newBoundaryTransport(req.Endpoint)
	if err != nil {
		return nil, err
	}
	return tos.NewClientV2(
		req.Endpoint,
		tos.WithRegion(profile.Region),
		tos.WithCredentials(tos.NewStaticCredentials(profile.AccessKeyID, profile.AccessKeySecret)),
		tos.WithHTTPTransport(transport),
		tos.WithMaxRetryCount(0),
		tos.WithEnableCRC(false),
	)
}

func safeHeaderMap(headers http.Header) (map[string]string, error) {
	grouped := map[string]map[string]struct{}{}
	for key, values := range headers {
		lower := strings.ToLower(key)
		if grouped[lower] == nil {
			grouped[lower] = map[string]struct{}{}
		}
		for _, value := range values {
			if lower == "x-tos-version-id" ||
				lower == "x-tos-request-id" {
				for _, part := range strings.Split(value, ",") {
					grouped[lower][strings.TrimSpace(part)] = struct{}{}
				}
				continue
			}
			grouped[lower][value] = struct{}{}
		}
	}
	result := map[string]string{}
	for lower, values := range grouped {
		if len(values) != 1 {
			return nil, errHeaderConflict
		}
		for value := range values {
			result[http.CanonicalHeaderKey(lower)] = value
		}
	}
	return result, nil
}

func requestInfoResult(err error) (int, map[string]string, string, error) {
	if err == nil {
		return 0, map[string]string{}, "", nil
	}
	var serverErr *tos.TosServerError
	if errors.As(err, &serverErr) {
		headers, headerErr := safeHeaderMap(serverErr.Header)
		if headerErr != nil {
			return serverErr.StatusCode, map[string]string{}, "HEADER_CONFLICT", headerErr
		}
		return serverErr.StatusCode, headers, serverErr.Code, nil
	}
	message := err.Error()
	if errors.Is(err, io.ErrUnexpectedEOF) ||
		strings.Contains(message, "unexpected EOF") {
		return 0, map[string]string{}, "EARLY_DISCONNECT", nil
	}
	for _, classified := range []error{
		errUploadTooLarge,
		errDownloadTooLarge,
		errRedirectBlocked,
		errResponseTooLarge,
		errHeaderConflict,
	} {
		if errors.Is(err, classified) ||
			strings.Contains(message, classified.Error()) {
			if classified == errHeaderConflict {
				return 0, map[string]string{}, classified.Error(), errHeaderConflict
			}
			return 0, map[string]string{}, classified.Error(), nil
		}
	}
	return 0, map[string]string{}, message, nil
}

func okResponse(requestID string, result any) protocolResponse {
	encoded, _ := json.Marshal(result)
	return protocolResponse{
		ProtocolVersion: protocolVersion,
		RequestID:       requestID,
		OK:              true,
		Result:          encoded,
	}
}

func stringPointer(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

func errResponse(requestID, code string, err error) protocolResponse {
	message := code
	if err != nil {
		message = err.Error()
	}
	return protocolResponse{
		ProtocolVersion: protocolVersion,
		RequestID:       requestID,
		OK:              false,
		Error: &protocolError{
			Code:    code,
			Message: message,
		},
	}
}

func normalizeBucketType(value enum.BucketType) *string {
	switch value {
	case enum.BucketTypeFNS:
		normalized := "fns"
		return &normalized
	case enum.BucketTypeHNS:
		normalized := "hns"
		return &normalized
	default:
		return nil
	}
}

func bucketInfoResultFor(out *tos.GetBucketInfoOutput) bucketInfoResult {
	var location *string
	if out.Bucket.Location != "" {
		value := out.Bucket.Location
		location = &value
	}
	return bucketInfoResult{
		StatusCode: out.StatusCode,
		Type:       normalizeBucketType(out.Bucket.Type),
		Location:   location,
	}
}

func aclGrantResultFor(grant tos.GrantV2) aclGrantResult {
	granteeType := "Unknown"
	var canned *string
	switch grant.GranteeV2.Type {
	case enum.GranteeUser:
		if grant.GranteeV2.Canned == "" {
			granteeType = "CanonicalUser"
		}
	case enum.GranteeGroup:
		switch grant.GranteeV2.Canned {
		case enum.CannedAllUsers:
			value := "AllUsers"
			canned = &value
			granteeType = "Group"
		case enum.CannedAuthenticatedUsers:
			value := "AuthenticatedUsers"
			canned = &value
			granteeType = "Group"
		}
	}
	return aclGrantResult{
		GranteeType: granteeType,
		Canned:      canned,
		Permission:  string(grant.Permission),
	}
}

func bucketAclResultFor(out *tos.GetBucketACLOutput) bucketAclResult {
	private := true
	grants := make([]aclGrantResult, 0, len(out.Grants))
	for _, grant := range out.Grants {
		if grant.GranteeV2.Type == enum.GranteeGroup ||
			grant.GranteeV2.Canned == enum.CannedAllUsers ||
			grant.GranteeV2.Canned == enum.CannedAuthenticatedUsers {
			private = false
		}
		grants = append(grants, aclGrantResultFor(grant))
	}
	return bucketAclResult{
		StatusCode: out.StatusCode,
		IsPrivate:  private,
		Grants:     grants,
	}
}

func executeRequest(req protocolRequest) protocolResponse {
	profile, err := roleProfileFor(req.Role)
	if err != nil {
		return errResponse(req.RequestID, "ROLE_IDENTITY_UNAVAILABLE", err)
	}
	if err := validateTarget(req, profile); err != nil {
		if err.Error() == "OFFLINE_MODE_REQUIRED" {
			return errResponse(req.RequestID, "OFFLINE_MODE_REQUIRED", err)
		}
		return errResponse(req.RequestID, "TARGET_REJECTED", err)
	}
	if req.Operation == "getTarget" {
		return okResponse(req.RequestID, req.Target)
	}
	client, err := newClient(req, profile)
	if err != nil {
		return errResponse(req.RequestID, "CLIENT_INIT_FAILED", err)
	}
	defer client.Close()

	ctx := context.Background()
	timeout := time.Duration(req.TimeoutMs) * time.Millisecond
	if timeout <= 0 || timeout > 60*time.Second {
		timeout = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	switch req.Operation {
	case "headBucket":
		input := struct {
			Bucket string `json:"bucket"`
		}{}
		if err := decodeStrict(req.Input, &input); err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if input.Bucket != req.Target.Bucket {
			return errResponse(req.RequestID, "BUCKET_REJECTED", errors.New("bucket must match target"))
		}
		out, err := client.HeadBucket(ctx, &tos.HeadBucketInput{Bucket: input.Bucket})
		if err != nil {
			status, _, code, classifiedErr := requestInfoResult(err)
			if classifiedErr != nil {
				return errResponse(req.RequestID, code, classifiedErr)
			}
			return okResponse(req.RequestID, putResult{StatusCode: status, Headers: map[string]string{}, ErrorCode: code})
		}
		headers, err := safeHeaderMap(out.Header)
		if err != nil {
			return errResponse(req.RequestID, "HEADER_CONFLICT", err)
		}
		return okResponse(req.RequestID, putResult{StatusCode: out.StatusCode, Headers: headers, RequestID: out.RequestID})
	case "getBucketInfo":
		input := struct {
			Bucket string `json:"bucket"`
		}{}
		if err := decodeStrict(req.Input, &input); err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if input.Bucket != req.Target.Bucket {
			return errResponse(req.RequestID, "BUCKET_REJECTED", errors.New("bucket must match target"))
		}
		out, err := client.GetBucketInfo(ctx, &tos.GetBucketInfoInput{Bucket: input.Bucket})
		if err != nil {
			status, _, code, classifiedErr := requestInfoResult(err)
			if classifiedErr != nil {
				return errResponse(req.RequestID, code, classifiedErr)
			}
			return okResponse(req.RequestID, bucketInfoResult{StatusCode: status, ErrorCode: code})
		}
		return okResponse(req.RequestID, bucketInfoResultFor(out))
	case "getBucketVersioning":
		input := struct {
			Bucket string `json:"bucket"`
		}{}
		if err := decodeStrict(req.Input, &input); err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if input.Bucket != req.Target.Bucket {
			return errResponse(req.RequestID, "BUCKET_REJECTED", errors.New("bucket must match target"))
		}
		out, err := client.GetBucketVersioning(ctx, &tos.GetBucketVersioningInput{Bucket: input.Bucket})
		if err != nil {
			status, _, code, classifiedErr := requestInfoResult(err)
			if classifiedErr != nil {
				return errResponse(req.RequestID, code, classifiedErr)
			}
			return okResponse(req.RequestID, putResult{StatusCode: status, Headers: map[string]string{}, ErrorCode: code})
		}
		return okResponse(req.RequestID, map[string]any{
			"statusCode": out.StatusCode,
			"status":     string(out.Status),
		})
	case "getBucketAcl":
		input := struct {
			Bucket string `json:"bucket"`
		}{}
		if err := decodeStrict(req.Input, &input); err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if input.Bucket != req.Target.Bucket {
			return errResponse(req.RequestID, "BUCKET_REJECTED", errors.New("bucket must match target"))
		}
		out, err := client.GetBucketACL(ctx, &tos.GetBucketACLInput{Bucket: input.Bucket})
		if err != nil {
			status, _, code, classifiedErr := requestInfoResult(err)
			if classifiedErr != nil {
				return errResponse(req.RequestID, code, classifiedErr)
			}
			return okResponse(req.RequestID, bucketAclResult{
				StatusCode: status,
				IsPrivate:  false,
				Grants:     []aclGrantResult{},
				ErrorCode:  code,
			})
		}
		return okResponse(req.RequestID, bucketAclResultFor(out))
	case "getBucketPolicy":
		input := struct {
			Bucket string `json:"bucket"`
		}{}
		if err := decodeStrict(req.Input, &input); err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if input.Bucket != req.Target.Bucket {
			return errResponse(req.RequestID, "BUCKET_REJECTED", errors.New("bucket must match target"))
		}
		out, err := client.GetBucketPolicyV2(ctx, &tos.GetBucketPolicyV2Input{Bucket: input.Bucket})
		if err != nil {
			status, _, code, classifiedErr := requestInfoResult(err)
			if classifiedErr != nil {
				return errResponse(req.RequestID, code, classifiedErr)
			}
			return okResponse(req.RequestID, bucketPolicyResult{
				StatusCode: status,
				ErrorCode:  code,
			})
		}
		policy := out.Policy
		return okResponse(req.RequestID, bucketPolicyResult{
			StatusCode: out.StatusCode,
			Policy:     &policy,
		})
	case "putObject", "putObjectWithResponseLoss", "putObjectFault":
		input := struct {
			ObjectKey         string            `json:"objectKey"`
			BodyBase64        string            `json:"bodyBase64"`
			Headers           map[string]string `json:"headers"`
			OperationIdentity string            `json:"operationIdentity"`
			AttemptIdentity   string            `json:"attemptIdentity"`
			TestContentMode   string            `json:"testContentMode"`
		}{}
		if err := decodeStrict(req.Input, &input); err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if !validObjectKey(req.Target.Prefix, input.ObjectKey) {
			return errResponse(req.RequestID, "OBJECT_KEY_REJECTED", errors.New("object key outside target prefix"))
		}
		if req.Operation == "putObjectWithResponseLoss" &&
			(req.Target.Environment != "OFFLINE_REPLICA" ||
				input.OperationIdentity == "" ||
				input.AttemptIdentity == "") {
			return errResponse(req.RequestID, "RESPONSE_LOSS_FIXTURE_INVALID", nil)
		}
		body, err := base64.StdEncoding.DecodeString(input.BodyBase64)
		if err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if int64(len(body)) > maxObjectBytes {
			return errResponse(req.RequestID, "UPLOAD_TOO_LARGE", errors.New("upload body exceeds limit"))
		}
		contentReader := io.Reader(bytes.NewReader(body))
		contentLength := int64(len(body))
		if req.Operation == "putObjectFault" {
			if req.Target.Environment != "OFFLINE_REPLICA" {
				return errResponse(req.RequestID, "FAULT_INJECTION_FORBIDDEN", nil)
			}
			switch input.TestContentMode {
			case "declared-over":
				contentLength = maxObjectBytes + 1
			case "unknown-over":
				contentLength = -1
				contentReader = &patternReader{
					remaining: maxObjectBytes + 1,
					failAfter: -1,
				}
			case "early-disconnect":
				contentLength = 10 * 1024 * 1024
				contentReader = &patternReader{
					remaining: contentLength,
					failAfter: 1024 * 1024,
					failErr:   io.ErrUnexpectedEOF,
				}
			default:
				return errResponse(req.RequestID, "FAULT_MODE_INVALID", nil)
			}
		}
		requestHeaders := map[string]string{}
		if value, ok := input.Headers["If-None-Match"]; ok {
			if value != "*" {
				return errResponse(req.RequestID, "HEADER_REJECTED", errors.New("unsupported If-None-Match value"))
			}
			requestHeaders["If-None-Match"] = value
		}
		if len(input.Headers) > len(requestHeaders) {
			return errResponse(req.RequestID, "HEADER_REJECTED", errors.New("header not allowed"))
		}
		meta := map[string]string{}
		if input.OperationIdentity != "" {
			meta["sandbox-operation-id"] = input.OperationIdentity
			meta["sandbox-drop-response"] = strconv.FormatBool(req.Operation == "putObjectWithResponseLoss")
		}
		if input.AttemptIdentity != "" {
			meta["sandbox-attempt-id"] = input.AttemptIdentity
		}
		put, putErr := client.PutObjectV2(ctx, &tos.PutObjectV2Input{
			PutObjectBasicInput: tos.PutObjectBasicInput{
				Bucket:        req.Target.Bucket,
				Key:           input.ObjectKey,
				ContentLength: contentLength,
				ContentType:   "application/pdf",
				Meta:          meta,
			},
			Content: contentReader,
			GenericInput: tos.GenericInput{
				RequestHeader: requestHeaders,
			},
		})
		if req.Operation == "putObjectWithResponseLoss" {
			result := responseLossResult{
				OperationIdentity: input.OperationIdentity,
				AttemptIdentity:   input.AttemptIdentity,
				ObjectKey:         input.ObjectKey,
				ClientResult:      "TRANSPORT_ERROR",
			}
			if putErr == nil {
				result.Outcome = "SUCCESS_RESPONSE"
				result.RequestDispatched = true
				result.VersionCreated = put.VersionID != ""
				result.WriteVersionID = stringPointer(put.VersionID)
				result.WriteRequestID = stringPointer(put.RequestID)
				result.StatusCode = put.StatusCode
				return errResponse(
					req.RequestID,
					"RESPONSE_LOSS_SUCCESS_RESPONSE",
					nil,
				)
			}
			var serverErr *tos.TosServerError
			if errors.As(putErr, &serverErr) {
				result.Outcome = "SERVER_REJECTED"
				result.RequestDispatched = true
				result.StatusCode = serverErr.StatusCode
				result.ErrorCode = serverErr.Code
				return errResponse(
					req.RequestID,
					"RESPONSE_LOSS_SERVER_REJECTED",
					nil,
				)
			}
			if errors.Is(putErr, errUploadTooLarge) ||
				strings.Contains(putErr.Error(), errUploadTooLarge.Error()) {
				result.Outcome = "REQUEST_NOT_SENT"
				result.ClientResult = "PRE_SEND_FAILURE"
				return errResponse(
					req.RequestID,
					"RESPONSE_LOSS_REQUEST_NOT_SENT",
					nil,
				)
			}
			head, headErr := client.HeadObjectV2(ctx, &tos.HeadObjectV2Input{
				Bucket: req.Target.Bucket,
				Key:    input.ObjectKey,
			})
			if headErr != nil {
				result.Outcome = "COMMIT_UNKNOWN"
				return errResponse(
					req.RequestID,
					"RESPONSE_LOSS_COMMIT_UNKNOWN",
					nil,
				)
			}
			headers, headerErr := safeHeaderMap(head.Header)
			if headerErr != nil {
				return errResponse(
					req.RequestID,
					"HEADER_CONFLICT",
					headerErr,
				)
			}
			result.RequestDispatched = true
			result.StatusCode = head.StatusCode
			if head.Meta == nil {
				result.Outcome = "COMMIT_UNKNOWN"
				return errResponse(
					req.RequestID,
					"RESPONSE_LOSS_COMMIT_UNKNOWN",
					nil,
				)
			}
			metaValue := func(key string) *string {
				value, ok := head.Meta.Get(key)
				if !ok {
					return nil
				}
				return stringPointer(value)
			}
			operationIdentity := metaValue("sandbox-operation-id")
			attemptIdentity := metaValue("sandbox-attempt-id")
			objectKey := metaValue("sandbox-object-key")
			writeRequestID := metaValue("sandbox-write-request-id")
			writeVersionID := metaValue("sandbox-write-version-id")
			dropExecutedValue := metaValue("sandbox-response-drop-executed")
			dropExecuted := dropExecutedValue != nil && *dropExecutedValue == "true"
			if operationIdentity != nil &&
				*operationIdentity == input.OperationIdentity &&
				attemptIdentity != nil &&
				*attemptIdentity == input.AttemptIdentity &&
				objectKey != nil &&
				*objectKey == input.ObjectKey &&
				writeRequestID != nil &&
				*writeRequestID != "" &&
				writeVersionID != nil &&
				validVersionID(*writeVersionID) &&
				dropExecuted {
				result.Outcome = "RESPONSE_LOST_CONFIRMED"
				result.VersionCreated = true
				result.WriteVersionID = writeVersionID
				result.WriteRequestID = writeRequestID
				result.ResponseDropExecuted = true
				if value := headers["X-Tos-Version-Id"]; value != *writeVersionID {
					result.Outcome = "COMMIT_UNKNOWN"
					return errResponse(
						req.RequestID,
						"RESPONSE_LOSS_COMMIT_UNKNOWN",
						nil,
					)
				}
				return okResponse(req.RequestID, result)
			}
			result.Outcome = "COMMIT_UNKNOWN"
			return errResponse(
				req.RequestID,
				"RESPONSE_LOSS_COMMIT_UNKNOWN",
				nil,
			)
		}
		if putErr != nil {
			status, headers, code, classifiedErr := requestInfoResult(putErr)
			if classifiedErr != nil {
				return errResponse(req.RequestID, code, classifiedErr)
			}
			if errors.Is(putErr, errUploadTooLarge) ||
				strings.Contains(putErr.Error(), errUploadTooLarge.Error()) {
				code = "UPLOAD_TOO_LARGE"
			} else if errors.Is(putErr, io.ErrUnexpectedEOF) ||
				strings.Contains(putErr.Error(), "unexpected EOF") {
				code = "EARLY_DISCONNECT"
			}
			return okResponse(req.RequestID, putResult{StatusCode: status, Headers: headers, ErrorCode: code})
		}
		headers, err := safeHeaderMap(put.Header)
		if err != nil {
			return errResponse(req.RequestID, "HEADER_CONFLICT", err)
		}
		return okResponse(req.RequestID, putResult{
			StatusCode: put.StatusCode,
			Headers:    headers,
			VersionID:  put.VersionID,
			RequestID:  put.RequestID,
		})
	case "getObjectV2":
		input := struct {
			ObjectKey string `json:"objectKey"`
			VersionID string `json:"versionId"`
		}{}
		if err := decodeStrict(req.Input, &input); err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if !validObjectKey(req.Target.Prefix, input.ObjectKey) {
			return errResponse(req.RequestID, "OBJECT_KEY_REJECTED", errors.New("object key outside target prefix"))
		}
		if !validVersionID(input.VersionID) {
			return errResponse(req.RequestID, "VERSION_ID_REJECTED", errors.New("invalid exact-read version"))
		}
		out, err := client.GetObjectV2(ctx, &tos.GetObjectV2Input{
			Bucket:    req.Target.Bucket,
			Key:       input.ObjectKey,
			VersionID: input.VersionID,
		})
		if err != nil {
			status, headers, code, classifiedErr := requestInfoResult(err)
			if classifiedErr != nil {
				return errResponse(req.RequestID, code, classifiedErr)
			}
			return okResponse(req.RequestID, getResult{StatusCode: status, Headers: headers, ErrorCode: code})
		}
		body, readErr := readAtMost(out.Content, maxObjectBytes)
		_ = out.Content.Close()
		if readErr != nil {
			return errResponse(req.RequestID, "DOWNLOAD_LIMIT_OR_READ_FAILED", readErr)
		}
		headers, err := safeHeaderMap(out.Header)
		if err != nil {
			return errResponse(req.RequestID, "HEADER_CONFLICT", err)
		}
		sum := sha256.Sum256(body)
		return okResponse(req.RequestID, getResult{
			StatusCode: out.StatusCode,
			Headers:    headers,
			BodyBase64: base64.StdEncoding.EncodeToString(body),
			SizeBytes:  int64(len(body)),
			SHA256:     hex.EncodeToString(sum[:]),
			RequestID:  out.RequestID,
		})
	case "listObjectVersions":
		input := struct {
			Prefix string `json:"prefix"`
		}{}
		if err := decodeStrict(req.Input, &input); err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if !strings.HasPrefix(input.Prefix, req.Target.Prefix) {
			return errResponse(req.RequestID, "PREFIX_REJECTED", errors.New("prefix outside target"))
		}
		versions := make([]listedVersion, 0)
		keyMarker := ""
		versionMarker := ""
		isComplete := false
		for page := 0; page < maxListPages; page++ {
			out, err := client.ListObjectVersionsV2(ctx, &tos.ListObjectVersionsV2Input{
				Bucket: req.Target.Bucket,
				ListObjectVersionsInput: tos.ListObjectVersionsInput{
					Prefix:          input.Prefix,
					KeyMarker:       keyMarker,
					VersionIDMarker: versionMarker,
					MaxKeys:         100,
				},
			})
			if err != nil {
				status, _, code, classifiedErr := requestInfoResult(err)
				if classifiedErr != nil {
					return errResponse(req.RequestID, code, classifiedErr)
				}
				return okResponse(req.RequestID, listResult{
					StatusCode: status,
					IsComplete: false,
					Versions:   versions,
					ErrorCode:  code,
				})
			}
			if _, err := safeHeaderMap(out.Header); err != nil {
				return errResponse(req.RequestID, "HEADER_CONFLICT", err)
			}
			for _, version := range out.Versions {
				versions = append(versions, listedVersion{Key: version.Key, VersionID: version.VersionID, IsDeleteMarker: false})
			}
			for _, marker := range out.DeleteMarkers {
				versions = append(versions, listedVersion{Key: marker.Key, VersionID: marker.VersionID, IsDeleteMarker: true})
			}
			if !out.IsTruncated {
				isComplete = true
				break
			}
			if out.NextKeyMarker == "" || out.NextVersionIDMarker == "" {
				break
			}
			keyMarker = out.NextKeyMarker
			versionMarker = out.NextVersionIDMarker
		}
		return okResponse(req.RequestID, listResult{StatusCode: 200, IsComplete: isComplete, Versions: versions})
	case "readServerOperationAssociation":
		input := struct {
			OperationIdentity  string `json:"operationIdentity"`
			ObjectKey          string `json:"objectKey"`
			WriteVersionID     string `json:"writeVersionId"`
			ExactReadRequestID string `json:"exactReadRequestId"`
		}{}
		if err := decodeStrict(req.Input, &input); err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if req.Target.Environment != "OFFLINE_REPLICA" {
			return errResponse(req.RequestID, "OFFLINE_MODE_REQUIRED", nil)
		}
		if !validObjectKey(req.Target.Prefix, input.ObjectKey) {
			return errResponse(req.RequestID, "OBJECT_KEY_REJECTED", nil)
		}
		if !validVersionID(input.WriteVersionID) {
			return errResponse(req.RequestID, "VERSION_ID_REJECTED", nil)
		}
		if input.OperationIdentity == "" || input.ExactReadRequestID == "" {
			return errResponse(req.RequestID, "ASSOCIATION_IDENTITY_REJECTED", nil)
		}
		out, err := client.HeadObjectV2(ctx, &tos.HeadObjectV2Input{
			Bucket:    req.Target.Bucket,
			Key:       input.ObjectKey,
			VersionID: input.WriteVersionID,
			GenericInput: tos.GenericInput{
				RequestHeader: map[string]string{
					"x-sandbox-exact-read-request-id": input.ExactReadRequestID,
				},
			},
		})
		if err != nil {
			_, _, code, classifiedErr := requestInfoResult(err)
			if classifiedErr != nil {
				return errResponse(req.RequestID, code, classifiedErr)
			}
			return okResponse(req.RequestID, associationResult{})
		}
		if _, err := safeHeaderMap(out.Header); err != nil {
			return errResponse(req.RequestID, "HEADER_CONFLICT", err)
		}
		if out.Meta == nil {
			return okResponse(req.RequestID, associationResult{})
		}
		get := func(key string) *string {
			value, ok := out.Meta.Get(key)
			if !ok {
				return nil
			}
			return &value
		}
		return okResponse(req.RequestID, associationResult{
			EvidenceSource:          "SERVER_OBJECT_METADATA",
			OperationIdentity:       get("sandbox-operation-id"),
			ObjectKey:               get("sandbox-object-key"),
			WriteRequestID:          get("sandbox-write-request-id"),
			WriteVersionID:          get("sandbox-write-version-id"),
			ExactReadRequestID:      get("sandbox-exact-read-request-id"),
			ExactReadVersionID:      get("sandbox-exact-read-version-id"),
			ExactReadSizeBytes:      get("sandbox-exact-read-size-bytes"),
			ExactReadChecksumSha256: get("sandbox-exact-read-checksum-sha256"),
		})
	case "probeDestructivePermissionDenied":
		input := struct {
			Target    map[string]any `json:"target"`
			ObjectKey string         `json:"objectKey"`
			VersionID string         `json:"versionId"`
		}{}
		if err := decodeStrict(req.Input, &input); err != nil {
			return errResponse(req.RequestID, "INPUT_INVALID", err)
		}
		if req.Target.Environment != "OFFLINE_REPLICA" {
			return errResponse(req.RequestID, "REAL_DELETE_PROBE_NOT_AUTHORIZED", nil)
		}
		if !validObjectKey(req.Target.Prefix, input.ObjectKey) {
			return errResponse(req.RequestID, "OBJECT_KEY_REJECTED", nil)
		}
		if !validVersionID(input.VersionID) {
			return errResponse(req.RequestID, "VERSION_ID_REJECTED", nil)
		}
		if stringMapValue(input.Target, "authorizationRefDigest") == "" ||
			stringMapValue(input.Target, "targetDigest") != offlineTargetDigest(req.Target) ||
			stringMapValue(input.Target, "accountId") != req.Target.AccountID ||
			stringMapValue(input.Target, "region") != req.Target.Region ||
			stringMapValue(input.Target, "bucket") != req.Target.Bucket ||
			stringMapValue(input.Target, "prefix") != req.Target.Prefix {
			return errResponse(req.RequestID, "PROBE_TARGET_REJECTED", nil)
		}
		return okResponse(req.RequestID, putResult{
			StatusCode: 403,
			Headers:    map[string]string{},
			ErrorCode:  "SYNTHETIC_OFFLINE_DENIED",
		})
	default:
		return errResponse(req.RequestID, "OPERATION_UNKNOWN", nil)
	}
}

func main() {
	reader := bufio.NewReaderSize(os.Stdin, 64*1024)
	writer := bufio.NewWriterSize(os.Stdout, 64*1024)
	var writeMu sync.Mutex
	var waitGroup sync.WaitGroup
	semaphore := make(chan struct{}, maxConcurrent)
	active := map[string]struct{}{}
	var pendingWireBytes int64
	var activeMu sync.Mutex
	var protocolPairMu sync.Mutex
	var protocolPairRequest *protocolRequest

	write := func(response protocolResponse) {
		encoded, err := json.Marshal(response)
		if err != nil {
			return
		}
		encoded = append(encoded, '\n')
		writeMu.Lock()
		_, _ = writer.Write(encoded)
		_ = writer.Flush()
		writeMu.Unlock()
	}
	writeRaw := func(encoded []byte) {
		writeMu.Lock()
		_, _ = writer.Write(encoded)
		_ = writer.Flush()
		writeMu.Unlock()
	}

	for {
		line, err := readBoundedLine(reader, maxFrameBytes)
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			write(errResponse("", "PROTOCOL_FRAME_INVALID", err))
			break
		}
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		var req protocolRequest
		if err := decodeStrict(line, &req); err != nil {
			write(errResponse("", "PROTOCOL_JSON_INVALID", err))
			break
		}
		if req.Operation == "_testProtocolFault" {
			if req.Target.Environment != "OFFLINE_REPLICA" {
				write(errResponse(req.RequestID, "PROTOCOL_FAULT_FORBIDDEN", nil))
				continue
			}
			input := struct {
				Mode string `json:"mode"`
			}{}
			if err := decodeStrict(req.Input, &input); err != nil {
				write(errResponse(req.RequestID, "INPUT_INVALID", err))
				continue
			}
			if input.Mode == "pair-hold" {
				protocolPairMu.Lock()
				if protocolPairRequest == nil {
					requestCopy := req
					protocolPairRequest = &requestCopy
					protocolPairMu.Unlock()
					continue
				}
				firstRequest := *protocolPairRequest
				protocolPairRequest = nil
				protocolPairMu.Unlock()
				firstResponse, _ := json.Marshal(
					okResponse(firstRequest.RequestID, struct{}{}),
				)
				secondResponse, _ := json.Marshal(
					okResponse(req.RequestID, map[string]any{
						"faultMode": "duplicate",
					}),
				)
				combined := append(firstResponse, '\n')
				combined = append(combined, secondResponse...)
				combined = append(combined, '\n')
				writeRaw(combined)
				continue
			}
			switch input.Mode {
			case "invalid-json":
				writeRaw([]byte("{invalid-json\n"))
			case "null-json":
				writeRaw([]byte("null\n"))
			case "array-json":
				writeRaw([]byte("[]\n"))
			case "null-result":
				writeRaw([]byte(`{"protocolVersion":1,"requestId":"` + req.RequestID + `","ok":true,"result":null}` + "\n"))
			case "invalid-result":
				writeRaw([]byte(`{"protocolVersion":1,"requestId":"` + req.RequestID + `","ok":true,"result":{"unexpected":true}}` + "\n"))
			case "duplicate":
				write(okResponse(req.RequestID, map[string]any{"faultMode": input.Mode}))
				write(okResponse(req.RequestID, map[string]any{"faultMode": input.Mode}))
			case "exit":
				go func() {
					time.Sleep(25 * time.Millisecond)
					os.Exit(42)
				}()
			case "partial-exit":
				writeRaw([]byte(`{"protocolVersion":1`))
				os.Exit(43)
			case "timeout":
				go func() {
					time.Sleep(2 * time.Second)
					os.Exit(44)
				}()
			case "hold":
				go func() {
					time.Sleep(30 * time.Second)
					os.Exit(45)
				}()
			default:
				write(errResponse(req.RequestID, "PROTOCOL_FAULT_MODE_INVALID", nil))
			}
			continue
		}
		activeMu.Lock()
		if _, exists := active[req.RequestID]; exists {
			activeMu.Unlock()
			write(errResponse(req.RequestID, "DUPLICATE_REQUEST_ID", nil))
			continue
		}
		frameBytes := int64(len(line))
		if err := pendingAdmissionError(
			len(active),
			pendingWireBytes,
			frameBytes,
		); err != nil {
			activeMu.Unlock()
			write(errResponse(req.RequestID, "SERVER_BUSY", err))
			continue
		}
		active[req.RequestID] = struct{}{}
		pendingWireBytes += frameBytes
		activeMu.Unlock()
		waitGroup.Add(1)
		go func(request protocolRequest, admittedBytes int64) {
			defer waitGroup.Done()
			semaphore <- struct{}{}
			defer func() { <-semaphore }()
			defer func() {
				activeMu.Lock()
				delete(active, request.RequestID)
				pendingWireBytes -= admittedBytes
				activeMu.Unlock()
			}()
			write(executeRequest(request))
		}(req, frameBytes)
	}
	waitGroup.Wait()
}
