@echo off
rem Pure ASCII on purpose: cmd.exe parses .cmd files using the active code page.
rem Chinese Windows uses 936 (GBK); a UTF-8 batch file (or chcp 65001 mid-file)
rem makes it swallow bytes and split Chinese lines into bogus commands.
rem All logic and Chinese messages live in demo/launch.mjs (UTF-8, run by Node).
title Omnibox Demo
node "%~dp0launch.mjs"
if errorlevel 1 pause
