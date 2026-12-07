// Fails before readiness. Setting exitCode lets the stderr write flush before exit.
process.stderr.write('boom\n')
process.exitCode = 3
