//go:build !windows && !darwin && !linux

package clientcore

import "errors"

func nativeWindowControl(action string, arg string) (bool, error) {
	return false, nil
}

func nativeOpenPath(targetPath string) error {
	return errors.New("desktop shell open unsupported on this platform")
}

func nativeOpenExternalURL(rawURL string) error {
	return errors.New("desktop shell open unsupported on this platform")
}
