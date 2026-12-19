import {ChevronDown,Ellipsis,UserPlus} from "../ui/icons";

export function Header(){
    return <header>
        <button className="logo" title="Projects" aria-label="Texium projects" data-action="projects">
            <svg viewBox="0 0 32 32" aria-hidden="true"><path fill="var(--accent)" d="M2 5h28l-4 6H6zM9 13h14l-7 15z"/></svg></button>
        <nav id="menus" role="menubar" aria-label="Editor menus">
            {["File","Edit","Insert","View","Format","Help"].map(label=>
            <button key={label} role="menuitem" aria-haspopup="menu" aria-expanded="false">{label}</button>)}
        </nav>
        <button id="title" data-action="projectMenu" aria-haspopup="menu" aria-expanded="false"><span id="projectName">Project</span><ChevronDown/></button>
        <button id="quick" title="Jump to" data-icon="search"><span>Jump to…</span> <kbd>⌘ K</kbd></button>
        <div className="right">
            <button data-action="history" data-icon="history" title="Version history"></button>
            <button data-action="layoutMenu" data-icon="columns-2" title="Layout" aria-haspopup="menu" aria-expanded="false"></button>
            <button data-action="mobileMenu" title="More actions"><Ellipsis/></button>
            <button data-action="share"><UserPlus/>Share</button>
        </div>
    </header>;
}
