import {Select} from "../ui/select";
import {ThemeButtons} from "../ui/theme";

// Controls keep their ids: the controller loads, applies and saves each one by id.
export function EditorPane({hidden}:{hidden:boolean}){
    return <div className="pane" hidden={hidden} id="writing">
        <label>Indentation<Select aria-label="Indentation" id="indent"><option value="2">2 spaces</option><option value="4">4 spaces</option><option value="8">8 spaces</option></Select></label>
        <label><div>Automatic suggestions<small>Suggest code completions while typing.</small></div><input type="checkbox" id="autoSuggest" defaultChecked/></label>
        <label><div>Wrap long lines<small>Keep lengthy lines within the editor.</small></div><input type="checkbox" id="wrapLines" defaultChecked/></label>
        <label>Fold sections and environments<input type="checkbox" id="folding" defaultChecked/></label>
        <label>Auto-close brackets<input type="checkbox" id="pairBrackets"/></label>
        <label>Show line numbers<input type="checkbox" id="numbers" defaultChecked/></label>
        <label><div>Highlight current line<small>Shade the line containing the cursor.</small></div><input type="checkbox" id="activeLine" defaultChecked/></label>
        <label><div>Code check<small>Flag unmatched environments, braces and math while you type.</small></div><input type="checkbox" id="codeCheck" defaultChecked/></label>
        <label><div>Spell check<small>Use the browser dictionary for this language.</small></div><Select aria-label="Spell check" id="spelling" defaultValue="off"><option value="off">Off</option><option value="en-US">English (US)</option><option value="en-GB">English (UK)</option><option value="de">German</option><option value="fr">French</option><option value="es">Spanish</option><option value="it">Italian</option><option value="pt">Portuguese</option><option value="nl">Dutch</option></Select></label>
        <label><div>Keybindings<small>Work in Vim or Emacs emulation mode.</small></div><Select aria-label="Keybindings" id="keymap" defaultValue="default"><option value="default">None</option><option value="vim">Vim</option><option value="emacs">Emacs</option></Select></label>
    </div>;
}

export function AppearancePane({hidden}:{hidden:boolean}){
    return <div className="pane" hidden={hidden} id="appearance">
        <div className="fact">Theme<ThemeButtons/></div>
        <label>Font size<Select aria-label="Font size" id="size" defaultValue="12">{[10,11,12,13,14,16,18,20,22,24].map(size=><option key={size} value={size}>{size}px</option>)}</Select></label>
        <label>Font family<Select aria-label="Font family" id="fontFamily" defaultValue="monaco"><option value="monaco">Monaco / Menlo / Consolas</option><option value="lucida">Lucida / Source Code Pro</option></Select></label>
        <label>Line height<Select aria-label="Line height" id="leading" defaultValue="1.6"><option value="1.33">Compact</option><option value="1.6">Normal</option><option value="2">Wide</option></Select></label>
        <pre id="sample"><span>\section</span>{"{Methods}"}
            We estimate <span>$E = mc^2$</span>.</pre>
    </div>;
}

export function CompilerPane({hidden}:{hidden:boolean}){
    return <div className="pane" hidden={hidden} id="compiler">
        <label><div>Main document<small>The top-level file that LaTeX compiles.</small></div><Select aria-label="Main document" id="mainFile" defaultValue="main.tex"><option value="main.tex">main.tex</option></Select></label>
        <label>TeX engine<Select aria-label="TeX engine" id="engine"><option value="">Project default</option><option value="pdflatex">pdfLaTeX</option><option value="xelatex">XeLaTeX</option><option value="lualatex">LuaLaTeX</option></Select></label>
        <label><div>Compile on open<small>Build the PDF when you open this project.</small></div><input type="checkbox" defaultChecked id="onOpen"/></label>
        <label><div>Live compilation<small>Save and compile after you pause typing.</small></div><input type="checkbox" id="automatic"/></label>
        <label>Typing pause<Select aria-label="Typing pause" id="delay" defaultValue="1200"><option value="600">0.6 seconds</option><option value="1200">1.2 seconds</option><option value="2500">2.5 seconds</option><option value="5000">5 seconds</option></Select></label>
        <label><div>Compile mode<small>Draft mode shows images as boxes for faster builds.</small></div><Select aria-label="Compile mode" id="compileMode" defaultValue="normal"><option value="normal">Normal</option><option value="draft">Fast (draft)</option></Select></label>
        <label><div>Stop on first error<small>Turn off to view the PDF that LaTeX produces despite errors.</small></div><input type="checkbox" defaultChecked id="stopOnError"/></label>
        <label>Open report on error<input type="checkbox" defaultChecked id="showErrors"/></label>
        <p>Live saves edited files before compiling the main document. These settings apply to the web editor.</p>
    </div>;
}

export function PreviewSettings({hidden}:{hidden:boolean}){
    return <div className="pane" hidden={hidden} id="preview">
        <label>Default view<Select aria-label="Default view" id="sizing"><option value="width">Fit width</option><option value="page">Fit page</option><option value="actual">100%</option></Select></label>
        <label>Page background<Select aria-label="Page background" id="paper"><option value="mist">Mist</option><option value="slate">Slate</option><option value="warm">Parchment</option></Select></label>
        <label>Page spacing<Select aria-label="Page spacing" id="gap" defaultValue="15"><option value="6">Compact</option><option value="15">Regular</option><option value="32">Wide</option></Select></label>
    </div>;
}
