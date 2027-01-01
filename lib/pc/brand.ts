/** Gives the Electron program the hospital's name and icon, so the taskbar, Task Manager and the file's details do not say "Electron". */
import * as PE from "pe-library";
import * as ResEdit from "resedit";

export const PROGRAM_NAME = "Kingdom Hospital";

/** The program with our icon and names in it. `ico` is a Windows icon file. The maker's copyright notice is left as it is. */
export function brandExe(exe: Buffer, ico: Buffer): Buffer {
  const program = PE.NtExecutable.from(exe, { ignoreCert: true });
  const resources = PE.NtExecutableResource.from(program);
  const icons = ResEdit.Data.IconFile.from(ico).icons.map((i) => i.data);
  for (const group of ResEdit.Resource.IconGroupEntry.fromEntries(resources.entries)) {
    ResEdit.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icons);
  }
  for (const info of ResEdit.Resource.VersionInfo.fromEntries(resources.entries)) {
    for (const language of info.getAllLanguagesForStringValues()) {
      info.setStringValues(language, {
        ProductName: PROGRAM_NAME,
        FileDescription: PROGRAM_NAME,
        CompanyName: "Kingdom Faith Based Hospital",
        InternalName: PROGRAM_NAME,
        OriginalFilename: `${PROGRAM_NAME}.exe`,
      });
    }
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(program);
  return Buffer.from(program.generate());
}
