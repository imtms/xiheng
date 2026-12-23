const ui = await Bun.build({
  entrypoints: ['./src/ui/app.tsx'],
  outdir: './dist/workbench',
  target: 'browser',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
})
if (!ui.success) throw new AggregateError(ui.logs, '工作台构建失败')
export {}
