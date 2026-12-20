import {ChevronDown,Ellipsis,Home,UserPlus} from "../ui/icons";

export function Header(){
    return <header>
        <button className="logo" title="Back to your projects" aria-label="Texium projects" data-action="projects">
            <svg className="logoMark" viewBox="0 0 32 32" aria-hidden="true"><path fill="var(--accent)" d="M2 5h28l-4 6H6zM9 13h14l-7 15z"/></svg><Home/></button>
        <nav id="menus" role="menubar" aria-label="Editor menus">
            {["File","Edit","Insert","View","Format","Help"].map(label=>
            <button key={label} role="menuitem" aria-haspopup="menu" aria-expanded="false">{label}</button>)}
        </nav>
        <button id="title" data-action="projectMenu" aria-haspopup="menu" aria-expanded="false"><span id="projectName">Project</span><ChevronDown/></button>
        <div className="right">
            <div id="onlineUsers"/>
            <button data-action="history" data-icon="history" title="History"></button>
            <button data-action="layoutMenu" data-icon="layout" title="Layout options" aria-haspopup="menu" aria-expanded="false"></button>
            <button data-action="mobileMenu" title="More actions"><Ellipsis/></button>
            <button data-action="share"><UserPlus/>Share</button>
        </div>
    </header>;
}
