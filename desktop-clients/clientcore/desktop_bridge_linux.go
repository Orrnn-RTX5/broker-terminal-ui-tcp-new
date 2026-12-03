//go:build linux

package clientcore

import "os/exec"

func nativeWindowControl(action string, arg string) (bool, error) {
	return false, nil
}

func startDetachedCommand(name string, args ...string) error {
	cmd := exec.Command(name, args...)
	if err := cmd.Start(); err != nil {
		return err
	}
	go func() {
		_ = cmd.Wait()
	}()
	return nil
}

func nativeOpenPath(targetPath string) error {
	return startDetachedCommand("xdg-open", targetPath)
}

func nativeOpenExternalURL(rawURL string) error {
	return startDetachedCommand("xdg-open", rawURL)
}
