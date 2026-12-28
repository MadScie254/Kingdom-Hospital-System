/**
 * The Kingdom Hospital PC tool: the one program the installer, the services and the Start Menu shortcuts run.
 * It is bundled with esbuild into installer/stage/pc/pc.cjs. Commands are added by the tasks that need them.
 */

export const USAGE = `Kingdom Hospital PC tool

Commands:
  --help    show this text
`;

export async function main(argv: string[]): Promise<number> {
  const [command = "--help"] = argv;
  if (command === "--help" || command === "-h") {
    console.log(USAGE);
    return 0;
  }
  console.error(`Unknown command "${command}".\n\n${USAGE}`);
  return 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e?.message || String(e));
      process.exit(1);
    },
  );
}
