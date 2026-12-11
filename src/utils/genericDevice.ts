type GenericStationType = 'master' | 'local' | 'remote';

interface StationDeviceData {
  stationType?: string;
  modelName?: string;
}

const LEGACY_GENERIC_MODEL_NAMES: Record<GenericStationType, string[]> = {
  master: ['汎用マスタ局', 'generic-master'],
  local: ['汎用ローカル局', 'generic-local'],
  remote: ['汎用リモート局', 'generic-remote']
};

export const isGenericStation = (data: StationDeviceData): boolean =>
  (data.stationType === 'master' || data.stationType === 'local' || data.stationType === 'remote')
  && !data.modelName;

export const normalizeLegacyGenericModelName = (data: StationDeviceData): void => {
  const stationType = data.stationType;
  if (
    (stationType === 'master' || stationType === 'local' || stationType === 'remote')
    && data.modelName
    && LEGACY_GENERIC_MODEL_NAMES[stationType].includes(data.modelName)
  ) {
    delete data.modelName;
  }
};
