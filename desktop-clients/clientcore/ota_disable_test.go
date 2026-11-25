package clientcore

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestIsOTADisabledByBuildOrEnv(t *testing.T) {
	origBuild := buildDisableOTA
	defer func() { buildDisableOTA = origBuild }()

	buildDisableOTA = ""
	t.Setenv("RTX5_DISABLE_OTA", "")
	if isOTADisabledByBuildOrEnv() {
		t.Fatal("expected OTA enabled by default when neither buildDisableOTA nor env is set")
	}

	buildDisableOTA = "true"
	if !isOTADisabledByBuildOrEnv() {
		t.Fatal("expected OTA disabled when buildDisableOTA=true")
	}

	buildDisableOTA = "1"
	if !isOTADisabledByBuildOrEnv() {
		t.Fatal("expected OTA disabled when buildDisableOTA=1")
	}

	buildDisableOTA = ""
	t.Setenv("RTX5_DISABLE_OTA", "1")
	if !isOTADisabledByBuildOrEnv() {
		t.Fatal("expected OTA disabled when RTX5_DISABLE_OTA=1")
	}

	t.Setenv("RTX5_DISABLE_OTA", "true")
	if !isOTADisabledByBuildOrEnv() {
		t.Fatal("expected OTA disabled when RTX5_DISABLE_OTA=true")
	}
}

func TestPersistClientConfigPreservesDisableOTA(t *testing.T) {
	dir := t.TempDir()
	dc := &DesktopClient{
		dataDir:          dir,
		targetTCPAddr:    "127.0.0.1:4443",
		superAdminTCP:    "51.195.188.172:9100",
		activeBrokerID:   "gamma",
		activeBrokerName: "Gamma Ltd",
		otaChannel:       "alpha",
		disableOTA:       true,
	}
	dc.persistClientConfig()

	raw, err := os.ReadFile(filepath.Join(dir, "client-config.json"))
	if err != nil {
		t.Fatalf("read client-config.json: %v", err)
	}
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal client-config.json: %v", err)
	}
	if v, ok := parsed["disable_ota"].(bool); !ok || !v {
		t.Fatalf("expected disable_ota=true after persistClientConfig, got %#v (%s)", parsed["disable_ota"], string(raw))
	}

	dc.disableOTA = false
	dc.persistClientConfig()
	raw2, err := os.ReadFile(filepath.Join(dir, "client-config.json"))
	if err != nil {
		t.Fatalf("read second client-config.json: %v", err)
	}
	var parsed2 map[string]any
	if err := json.Unmarshal(raw2, &parsed2); err != nil {
		t.Fatalf("unmarshal second client-config.json: %v", err)
	}
	if _, exists := parsed2["disable_ota"]; exists {
		t.Fatalf("expected disable_ota omitted when false, got %#v", parsed2["disable_ota"])
	}
}
