// Ghidra headless post-script: export functions/decompiled C/disasm/strings to JSON.
// Usage: analyzeHeadless <projLoc> <projName> -import <bin> -scriptPath <dir> -postScript ExportReSnapshot.java <out.json>
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.listing.Program;
import ghidra.program.model.symbol.SymbolTable;
import ghidra.program.model.listing.FunctionIterator;
import ghidra.program.model.listing.Instruction;
import ghidra.program.model.listing.InstructionIterator;
import ghidra.program.model.listing.Data;
import ghidra.program.model.listing.DataIterator;
import java.io.FileWriter;
import java.util.Iterator;

public class ExportReSnapshot extends GhidraScript {

    private static String esc(String s) {
        if (s == null) return "";
        StringBuilder b = new StringBuilder(s.length() + 16);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '\\': b.append("\\\\"); break;
                case '"': b.append("\\\""); break;
                case '\n': b.append("\\n"); break;
                case '\r': b.append("\\r"); break;
                case '\t': b.append("\\t"); break;
                default:
                    if (c < 0x20) b.append(String.format("\\u%04x", (int) c));
                    else b.append(c);
            }
        }
        return b.toString();
    }

    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        String outPath = (args != null && args.length > 0) ? args[0] : "re_snapshot.json";
        Program prog = currentProgram;
        StringBuilder sb = new StringBuilder(1 << 20);
        sb.append("{\n");

        // entry points
        sb.append("  \"entry_points\": [");
        SymbolTable st = prog.getSymbolTable();
        boolean first = true;
        Iterator<Address> it = st.getExternalEntryPointIterator();
        int n = 0;
        while (it.hasNext() && n < 8) {
            Address a = it.next();
            if (!first) sb.append(", ");
            sb.append("\"").append(a.toString()).append("\"");
            first = false;
            n++;
        }
        sb.append("],\n");

        // arch info
        sb.append("  \"language\": \"").append(esc(prog.getLanguageID().toString())).append("\",\n");
        sb.append("  \"processor\": \"").append(esc(prog.getLanguage().getProcessor().toString())).append("\",\n");
        sb.append("  \"big_endian\": ").append(prog.getMemory().isBigEndian() ? "true" : "false").append(",\n");
        sb.append("  \"address_size\": ").append(prog.getAddressFactory().getDefaultAddressSpace().getSize()).append(",\n");
        sb.append("  \"image_base\": \"").append(prog.getImageBase().toString()).append("\",\n");

        // strings
        sb.append("  \"strings\": [\n");
        DataIterator dit = prog.getListing().getDefinedData(true);
        first = true;
        int count = 0;
        while (dit.hasNext() && count < 400) {
            Data d = dit.next();
            if (d == null || !d.hasStringValue()) continue;
            Object vObj = d.getValue();
            String v = (vObj instanceof String) ? (String) vObj : null;
            if (v == null || v.length() < 4) continue;
            if (!first) sb.append(",\n");
            String vv = v.length() > 120 ? v.substring(0, 120) : v;
            sb.append("    {\"addr\": \"").append(d.getAddress().toString()).append("\", \"value\": \"")
              .append(esc(vv)).append("\"}");
            first = false;
            count++;
        }
        sb.append("\n  ],\n");

        // functions + decompiled + disasm
        DecompInterface dec = new DecompInterface();
        dec.openProgram(prog);
        sb.append("  \"functions\": [\n");
        FunctionIterator fit = prog.getFunctionManager().getFunctions(true);
        first = true;
        while (fit.hasNext()) {
            Function f = fit.next();
            if (monitor.isCancelled()) break;
            long size = f.getBody().getNumAddresses();
            String decomp = "";
            DecompileResults res = dec.decompileFunction(f, 90, monitor);
            if (res != null && res.decompileCompleted() && res.getDecompiledFunction() != null) {
                decomp = res.getDecompiledFunction().getC();
                if (decomp.length() > 200000) {
                    decomp = decomp.substring(0, 200000) + "\n/* ...truncated... */\n";
                }
            }
            if (!first) sb.append(",\n");
            sb.append("    {\"name\": \"").append(esc(f.getName())).append("\", \"entry\": \"")
              .append(f.getEntryPoint().toString()).append("\", \"size\": ").append(size).append(",\n");
            sb.append("     \"decompiled\": \"").append(esc(decomp)).append("\",\n");
            sb.append("     \"disasm\": [\n");
            InstructionIterator iit = prog.getListing().getInstructions(f.getBody(), true);
            StringBuilder dis = new StringBuilder();
            int li = 0;
            while (iit.hasNext() && li < 400) {
                Instruction ins = iit.next();
                if (li > 0) dis.append(",\n");
                dis.append("      {\"addr\": \"").append(ins.getAddress().toString())
                   .append("\", \"text\": \"").append(esc(ins.toString())).append("\"}");
                li++;
            }
            sb.append(dis);
            sb.append("\n     ]\n    }");
            first = false;
        }
        dec.dispose();
        sb.append("\n  ]\n}\n");

        try (FileWriter w = new FileWriter(outPath)) {
            w.write(sb.toString());
        }
        println("ExportReSnapshot: wrote " + outPath);
    }
}
