// SPDX-License-Identifier: Apache-2.0
import { GitHub, Redo, Undo } from '@mui/icons-material';
import { Alert, AppBar, Box, Button, IconButton, Menu, MenuItem, Snackbar, Toolbar, Tooltip, Typography } from '@mui/material';
import { useCallback, useEffect, useState } from 'react';
import { ReactFlowProvider } from 'reactflow';

import FlowEditor from './components/FlowEditor';
import { loadCspIndex } from './services/cspLoader';
import { useFlowStore } from './store/flowStore';
import type { FlowSerializable } from './types/flow';
import { exportAsGxWorks3Csv, exportAsJson } from './utils/exporters';
import { createGxWorks3Csv, parseGxWorks3Csv } from './utils/gxWorks3Csv';

export default function App() {
  const { toSerializable, undo, redo, history, future, loadFromSerializable } = useFlowStore();
  const [csvNotice, setCsvNotice] = useState<{ severity: 'info' | 'error'; message: string } | null>(null);
  const [exportMenuAnchor, setExportMenuAnchor] = useState<HTMLElement | null>(null);

  const handleImport = useCallback((file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const text = String(reader.result || '');
        const json = JSON.parse(text) as Partial<FlowSerializable>;
        // 最低限のスキーマ検証
        if (!json || typeof json !== 'object') throw new Error('Invalid JSON');
        if (!Array.isArray(json.nodes) || !Array.isArray(json.edges)) throw new Error('nodes/edges missing');
        // version マイグレーション (将来拡張余地)
        const version = typeof json.version === 'number' ? json.version : 1;
        const imported: FlowSerializable = {
          nodes: json.nodes as any,
          edges: json.edges as any,
          version,
          updatedAt: new Date().toISOString(),
          communicationMode: json.communicationMode // ユニキャスト/マルチキャスト設定を保持
        };
        loadFromSerializable(imported);
      } catch (e: any) {
        alert('Import failed: ' + (e?.message || e));
      }
    };
    reader.readAsText(file);
  }, []);

  const handleGxWorks3Import = useCallback(async (file: File) => {
    try {
      const [bytes, { devices }] = await Promise.all([file.arrayBuffer(), loadCspIndex()]);
      const { flow, skippedExpansionUnits } = parseGxWorks3Csv(bytes, devices);
      loadFromSerializable(flow);
      setCsvNotice({
        severity: 'info',
        message: '局一覧を取り込みました。構成チェックの前に配線してください。'
          + (skippedExpansionUnits ? ` 汎用増設ユニット${skippedExpansionUnits}台とその点数は取り込んでいません。` : '')
      });
    } catch (error) {
      setCsvNotice({
        severity: 'error',
        message: `GX Works3用CSVを取り込めませんでした: ${error instanceof Error ? error.message : String(error)}`
      });
    }
  }, [loadFromSerializable]);

  const triggerImportDialog = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.csv,application/json,text/csv';
    input.onchange = () => {
      const file = input.files && input.files[0];
      if (!file) return;
      if (file.name.toLowerCase().endsWith('.csv')) {
        void handleGxWorks3Import(file);
      } else {
        handleImport(file);
      }
    };
    input.click();
  };

  const handleExport = useCallback(() => {
    const data = toSerializable();
    exportAsJson(data, 'flowchart.json');
  }, [toSerializable]);

  const handleGxWorks3Export = useCallback(async () => {
    try {
      const flow = toSerializable();
      const { devices } = await loadCspIndex();
      const bytes = createGxWorks3Csv(flow, devices);
      exportAsGxWorks3Csv(bytes);
      setCsvNotice({
        severity: 'info',
        message: 'IPアドレスなどの未設定項目と配線は、GX Works3側で確認してください。'
      });
    } catch (error) {
      setCsvNotice({
        severity: 'error',
        message: `GX Works3用CSVを出力できませんでした: ${error instanceof Error ? error.message : String(error)}`
      });
    }
  }, [toSerializable]);

  const handleUndo = useCallback(() => {
    undo();
  }, [undo]);

  const handleRedo = useCallback(() => {
    redo();
  }, [redo]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === 'z') {
        event.preventDefault();
        undo();
      } else if ((event.ctrlKey || event.metaKey) && event.key === 'y') {
        event.preventDefault();
        redo();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo]);

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <AppBar position="static" color="primary" sx={{ flexShrink: 0 }}>
        <Toolbar variant="dense">
          <Typography variant="h6" sx={{ flexGrow: 1 }}>
            CC-Link IE TSN 構成チェックツール
          </Typography>
          <Tooltip title="元に戻す (Ctrl+Z)">
            <span>
              <IconButton
                color="inherit"
                onClick={handleUndo}
                disabled={history.length === 0}
                size="small"
              >
                <Undo />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title="やり直し (Ctrl+Y)">
            <span>
              <IconButton
                color="inherit"
                onClick={handleRedo}
                disabled={future.length === 0}
                size="small"
              >
                <Redo />
              </IconButton>
            </span>
          </Tooltip>
          {/* Global class/speed toggles removed (always per-node now) */}
          <Button color="inherit" size="small" onClick={triggerImportDialog} sx={{ mr: 1 }}>
            Import
          </Button>
          <Button
            color="inherit"
            size="small"
            id="export-button"
            aria-controls={exportMenuAnchor ? 'export-menu' : undefined}
            aria-haspopup="menu"
            aria-expanded={exportMenuAnchor ? 'true' : undefined}
            onClick={event => setExportMenuAnchor(event.currentTarget)}
          >
            Export
          </Button>
          <Menu
            id="export-menu"
            anchorEl={exportMenuAnchor}
            open={exportMenuAnchor !== null}
            onClose={() => setExportMenuAnchor(null)}
            MenuListProps={{ 'aria-labelledby': 'export-button' }}
          >
            <MenuItem onClick={() => { setExportMenuAnchor(null); handleExport(); }}>JSON</MenuItem>
            <MenuItem onClick={() => { setExportMenuAnchor(null); void handleGxWorks3Export(); }}>GX Works3 CSV</MenuItem>
          </Menu>
          <Tooltip title="GitHub Repository">
            <IconButton
              color="inherit"
              size="small"
              component="a"
              href="https://github.com/MitsubishiElectric/CCIETSN-Structure-Check-Tool"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="GitHub Repository"
              sx={{ ml: 1 }}
            >
              <GitHub />
            </IconButton>
          </Tooltip>
        </Toolbar>
      </AppBar>
      <Box sx={{ flex: 1, minHeight: 0 }}>
        <ReactFlowProvider>
          <FlowEditor />
        </ReactFlowProvider>
      </Box>
      <Snackbar open={csvNotice !== null} onClose={() => setCsvNotice(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={csvNotice?.severity} onClose={() => setCsvNotice(null)}>
          {csvNotice?.message}
        </Alert>
      </Snackbar>
    </Box>
  );
}
