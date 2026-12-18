export const DEFAULT_MAX_FILES = 20000;

export const DEFAULT_MAX_FILE_BYTES = 1048576;

export interface ScanLimits {
	maxFiles: number;
	maxFileBytes: number;
}

export const DEFAULT_LIMITS: ScanLimits = {
	maxFiles: DEFAULT_MAX_FILES,
	maxFileBytes: DEFAULT_MAX_FILE_BYTES,
};
